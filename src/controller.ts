import {
  collectScope,
  hasSource,
  imageKind,
  isHtmlImage,
  isSvgImage,
  resolveImageUrl,
  selectedSource,
  sourceKey,
} from "./dom";
import { subscribeShadowRoots } from "./shadow";
import { subscribeResize } from "./signals";
import { parseFetchableUrl, probeStatus, timingStatus } from "./status";
import type {
  ImageFailure,
  ImagesTrackerSnapshot,
  ResolveStatusContext,
  ResolveStatusFn,
  TrackerStatus,
  TrackedImage,
  UseImagesTrackerOptions,
} from "./types";

export type SnapshotScheduler = (task: () => void) => void;

export interface ImagesTrackerConfig {
  /** Receives a snapshot whenever the derived state changes. */
  onChange: (snapshot: ImagesTrackerSnapshot) => void;
  /** Read lazily so callers can update options without recreating the tracker. */
  getOptions?: () => UseImagesTrackerOptions;
  /** Override emission scheduling (mainly for tests). Defaults to a microtask. */
  schedule?: SnapshotScheduler;
}

interface ImageRecord {
  img: TrackedImage;
  kind: "img" | "svg-image";
  key: string;
  url: string;
  /** `currentSrc` captured when the record was created ("" when unresolved). */
  selectedUrl: string;
  settled: boolean;
  /** Monotonic settle order; used to retain the most recent failures. */
  settleSeq: number;
  failure?: ImageFailure;
  onLoad?: () => void;
  onError?: () => void;
}

type StatusStrategy = "off" | "timing" | "probe" | "custom";

const IDLE_SNAPSHOT: ImagesTrackerSnapshot = {
  status: "idle",
  total: 0,
  settled: 0,
  pending: 0,
  deferred: 0,
  failures: [],
};

const defaultSchedule: SnapshotScheduler = (task) => {
  if (typeof queueMicrotask === "function") {
    queueMicrotask(task);
  } else {
    void Promise.resolve().then(task);
  }
};

const DEFAULT_FAILURE_LIMIT = 100;
const DEFAULT_MAX_PROBES = 4;
const DEFAULT_RESOLVER_TIMEOUT_MS = 5_000;
const DECODE_TIMEOUT_MS = 2_000;

const OBSERVED_ATTRIBUTES = ["src", "srcset", "sizes", "media", "type", "href", "xlink:href"];

/**
 * Framework-agnostic image load tracker.
 *
 * All state is derived from the current DOM and a map of records, so
 * reconciliation is idempotent: running it twice cannot double-count.
 */
export class ImagesTracker {
  private readonly records = new Map<TrackedImage, ImageRecord>();
  private container: HTMLElement | null = null;
  private readonly observers = new Map<Node, MutationObserver>();
  private readonly extraRoots = new Set<Node>();
  private readonly iframeUnlisteners = new Map<HTMLIFrameElement, () => void>();
  private readonly lazyRestore = new Map<HTMLImageElement, string | null>();
  private readonly preloadRefs = new Map<HTMLImageElement, HTMLImageElement>();
  private readonly decodeTimers = new Set<ReturnType<typeof setTimeout>>();
  private shadowUnsub: (() => void) | null = null;
  private resizeUnsub: (() => void) | null = null;
  private recheckCancel: (() => void) | null = null;
  private generation = 0;
  private settleCounter = 0;
  private awaitingInitial = false;
  private hasSeenImages = false;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private initialToken = 0;
  private pendingAbort: AbortController | null = null;
  private activeProbes = 0;
  private readonly probeQueue: Array<() => void> = [];
  private batchDepth = 0;
  private scheduled = false;
  private disposed = false;
  private lastSnapshot: ImagesTrackerSnapshot = IDLE_SNAPSHOT;

  constructor(private readonly config: ImagesTrackerConfig) {}

  /** Begin (or continue) tracking `container`. */
  start(container: HTMLElement): void {
    if (this.disposed) return;
    if (this.container === container) {
      this.reconcile();
      return;
    }

    this.teardownContainer();
    this.container = container;
    this.awaitingInitial = true;
    this.hasSeenImages = false;

    this.reconcile();
  }

  /** Stop tracking and return to the idle state. */
  detach(): void {
    if (this.disposed) return;
    this.teardownContainer();
    this.container = null;
    this.awaitingInitial = false;
    this.hasSeenImages = false;
    this.emit();
  }

  /** Discard all records, re-scan the container, and restart tracking. */
  repeating(): void {
    if (this.disposed || !this.container) return;
    this.generation += 1;
    this.abortPending();
    this.cancelRecheck();
    this.cancelDecodeTimers();
    this.restoreAllLazy();
    this.clearRecords();
    this.awaitingInitial = true;
    this.hasSeenImages = false;
    this.reconcile();
  }

  /**
   * Confirm that an empty container is final. Transitions an empty
   * `"initial"` container to `"done"`; no-op once images are tracked.
   */
  markReady(): void {
    if (this.disposed || !this.container) return;
    if (this.records.size > 0) return;
    this.awaitingInitial = false;
    this.cancelInitialTimer();
    this.emit();
  }

  /**
   * Track an additional root — a closed shadow root created before the
   * tracker attached, or any other subtree the traversal cannot reach.
   */
  addRoot(root: ShadowRoot | Document | Element): void {
    if (this.disposed) return;
    if (this.extraRoots.has(root)) return;
    this.extraRoots.add(root);
    if (this.container) this.reconcile();
  }

  /** Drop every root added through `addRoot`. */
  clearRoots(): void {
    if (this.extraRoots.size === 0) return;
    this.extraRoots.clear();
    if (this.container) this.reconcile();
  }

  /** Compute the current snapshot without emitting it. */
  getSnapshot(): ImagesTrackerSnapshot {
    return this.snapshot();
  }

  /** Permanently stop tracking and invalidate all pending async work. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    this.teardownContainer();
    this.container = null;
    this.lastSnapshot = IDLE_SNAPSHOT;
  }

  private opt<K extends keyof UseImagesTrackerOptions>(
    key: K,
  ): UseImagesTrackerOptions[K] {
    return this.config.getOptions?.()[key];
  }

  private shadowMode(): "off" | "open" | "all" {
    const mode = this.opt("shadowDom");
    if (mode === "off" || mode === "open" || mode === "all") return mode;
    return this.opt("includeShadowDom") === true ? "open" : "off";
  }

  private statusStrategy(): StatusStrategy {
    const raw = this.opt("resolveErrorStatus") ?? "probe";
    if (raw === "head") return "probe";
    return raw;
  }

  private reconcile(): void {
    if (this.disposed || !this.container) return;

    this.pruneExtraRoots();
    this.syncSubscriptions();

    const scope = collectScope(this.container, {
      shadow: this.shadowMode() !== "off",
      iframes: this.opt("iframes") === true,
      svgImages: this.opt("svgImages") === true,
      extraRoots: this.extraRoots,
    });
    this.syncObservers(scope.roots);
    this.syncIframes(scope.frames);

    this.runBatch(() => {
      const present = new Set<TrackedImage>(scope.images);

      for (const [img, record] of [...this.records]) {
        if (!present.has(img)) {
          this.removeRecord(img, record);
        }
      }

      for (const img of scope.images) {
        if (!hasSource(img)) {
          const stale = this.records.get(img);
          if (stale) this.removeRecord(img, stale);
          continue;
        }

        const key = sourceKey(img);
        const current = selectedSource(img);
        const existing = this.records.get(img);
        if (existing) {
          if (existing.key === key) {
            if (current && existing.selectedUrl && current !== existing.selectedUrl) {
              // The browser selected a different source without an
              // attribute change (sizes / <picture> media / responsive).
              this.removeRecord(img, existing);
            } else {
              if (current && !existing.selectedUrl) {
                existing.selectedUrl = current;
                existing.url = current;
              }
              continue;
            }
          } else {
            this.removeRecord(img, existing);
          }
        }

        const record: ImageRecord = {
          img,
          kind: imageKind(img),
          key,
          url: resolveImageUrl(img),
          selectedUrl: current,
          settled: false,
          settleSeq: 0,
        };
        this.records.set(img, record);
        this.attach(record);
      }
    });

    if (this.records.size > 0) {
      this.hasSeenImages = true;
      this.awaitingInitial = false;
      this.cancelInitialTimer();
    } else if (this.awaitingInitial && !this.hasSeenImages) {
      this.scheduleInitialDecision();
    }
  }

  /** Drop extra roots whose host/document left the document. */
  private pruneExtraRoots(): void {
    for (const root of [...this.extraRoots]) {
      const anyRoot = root as unknown as {
        nodeType?: number;
        host?: { isConnected?: boolean };
        defaultView?: unknown;
      };
      if (anyRoot.nodeType === 9) {
        if (!anyRoot.defaultView) this.extraRoots.delete(root);
      } else if (anyRoot.host && anyRoot.host.isConnected === false) {
        this.extraRoots.delete(root);
      }
    }
  }

  private syncSubscriptions(): void {
    const wantShadow = this.shadowMode() === "all";
    if (wantShadow && !this.shadowUnsub) {
      this.shadowUnsub = subscribeShadowRoots((root) => {
        if (this.disposed) return;
        if (root.mode === "closed") {
          this.addRoot(root);
        } else if (this.container) {
          this.reconcile();
        }
      });
    } else if (!wantShadow && this.shadowUnsub) {
      this.shadowUnsub();
      this.shadowUnsub = null;
    }

    const wantResize = this.opt("recheckOnResize") !== false;
    if (wantResize && !this.resizeUnsub) {
      this.resizeUnsub = subscribeResize(() => {
        if (this.disposed || !this.container) return;
        this.reconcile();
        // Responsive source selection can update after the resize event
        // (for example <picture><source media>). Re-check once on the
        // next frame so the new currentSrc is observed.
        this.scheduleRecheck();
      });
    } else if (!wantResize && this.resizeUnsub) {
      this.resizeUnsub();
      this.resizeUnsub = null;
    }
  }

  private releaseSubscriptions(): void {
    this.shadowUnsub?.();
    this.shadowUnsub = null;
    this.resizeUnsub?.();
    this.resizeUnsub = null;
  }

  /**
   * Observe every root in scope; drop observers for roots that left.
   * Callbacks inspect mutation records first so unrelated attribute
   * changes (for example `<a href>` updates) do not trigger a scan.
   */
  private syncObservers(roots: Node[]): void {
    if (this.opt("observe") === false || typeof MutationObserver !== "function") {
      for (const observer of this.observers.values()) {
        observer.disconnect();
      }
      this.observers.clear();
      return;
    }

    const wanted = new Set(roots);
    for (const [root, observer] of [...this.observers]) {
      if (!wanted.has(root)) {
        observer.disconnect();
        this.observers.delete(root);
      }
    }

    for (const root of roots) {
      if (this.observers.has(root)) continue;
      const observer = new MutationObserver((records) => this.handleMutations(records));
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: OBSERVED_ATTRIBUTES,
      });
      this.observers.set(root, observer);
    }
  }

  private handleMutations(records: MutationRecord[]): void {
    if (this.disposed || !this.container) return;

    let relevant = false;
    let selectionChanged = false;
    for (const record of records) {
      if (record.type === "childList") {
        relevant = true;
        continue;
      }
      if (record.type !== "attributes") continue;

      const target = record.target as Element;
      const name = record.attributeName ?? "";
      const local = target.localName;
      const sourceAttr =
        name === "src" ||
        name === "srcset" ||
        name === "sizes" ||
        name === "href" ||
        name === "xlink:href";

      if (local === "source") {
        if (sourceAttr || name === "media" || name === "type") {
          relevant = true;
          selectionChanged = true;
        }
      } else if ((isHtmlImage(target) || isSvgImage(target)) && sourceAttr) {
        relevant = true;
        selectionChanged = true;
      }
    }

    if (!relevant) return;
    this.reconcile();
    // Source selection (currentSrc) may update after the attribute
    // mutation is delivered; re-check once layout has settled.
    if (selectionChanged) this.scheduleRecheck();
  }

  private scheduleRecheck(): void {
    if (this.disposed || !this.container || this.recheckCancel) return;

    if (typeof requestAnimationFrame === "function") {
      const id = requestAnimationFrame(() => {
        this.recheckCancel = null;
        if (!this.disposed && this.container) this.reconcile();
      });
      this.recheckCancel = () => cancelAnimationFrame(id);
    } else {
      const id = setTimeout(() => {
        this.recheckCancel = null;
        if (!this.disposed && this.container) this.reconcile();
      }, 16);
      this.recheckCancel = () => clearTimeout(id);
    }
  }

  private cancelRecheck(): void {
    this.recheckCancel?.();
    this.recheckCancel = null;
  }

  private syncIframes(frames: HTMLIFrameElement[]): void {
    const wanted = new Set(frames);
    for (const [frame, off] of [...this.iframeUnlisteners]) {
      if (!wanted.has(frame)) {
        off();
        this.iframeUnlisteners.delete(frame);
      }
    }

    for (const frame of frames) {
      if (this.iframeUnlisteners.has(frame)) continue;
      const onLoad = () => {
        if (!this.disposed && this.container) this.reconcile();
      };
      frame.addEventListener("load", onLoad);
      this.iframeUnlisteners.set(frame, () => frame.removeEventListener("load", onLoad));
    }
  }

  /**
   * Empty-container decision: resolve `"initial"` → `"done"` on the next
   * task (after microtask-delivered mutations had a chance to add images),
   * unless `emptyBehavior: "pending"` keeps waiting for real content.
   */
  private scheduleInitialDecision(): void {
    if (this.initialTimer) return;
    if (this.opt("emptyBehavior") === "pending") return;
    const token = ++this.initialToken;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      if (this.disposed || token !== this.initialToken) return;
      if (!this.container || this.records.size > 0) return;
      this.awaitingInitial = false;
      this.emit();
    }, 0);
  }

  private cancelInitialTimer(): void {
    this.initialToken += 1;
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
  }

  private attach(record: ImageRecord): void {
    const { img } = record;

    if (isHtmlImage(img) && img.complete) {
      if (img.naturalWidth > 0) {
        this.settle(record, "load");
      } else {
        // `complete` is true for broken images, but also for some valid
        // images without intrinsic dimensions (SVG with only a viewBox).
        // `decode()` distinguishes the two without a network request.
        this.decodeCached(record, img);
      }
      return;
    }

    record.onLoad = () => this.settle(record, "load");
    record.onError = () => this.settle(record, "error");
    img.addEventListener("load", record.onLoad, { once: true });
    img.addEventListener("error", record.onError, { once: true });

    this.applyForceLoad(record);
  }

  private decodeCached(record: ImageRecord, img: HTMLImageElement): void {
    const decode = (img as { decode?: () => Promise<void> }).decode;
    if (typeof decode !== "function") {
      this.settle(record, "error");
      return;
    }

    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (kind: "load" | "error"): void => {
      if (done) return;
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        this.decodeTimers.delete(timer);
      }
      if (this.disposed) return;
      if (this.records.get(record.img) !== record) return;
      this.settle(record, kind);
    };

    timer = setTimeout(() => {
      finish(img.naturalWidth > 0 ? "load" : "error");
    }, DECODE_TIMEOUT_MS);
    this.decodeTimers.add(timer);

    let promise: Promise<void>;
    try {
      promise = Promise.resolve(decode.call(img));
    } catch {
      finish("error");
      return;
    }
    promise.then(
      () => finish("load"),
      () => finish("error"),
    );
  }

  private applyForceLoad(record: ImageRecord): void {
    const mode = this.opt("forceLoad") ?? "off";
    if (mode === "off") return;
    const { img } = record;
    if (!isHtmlImage(img)) return;
    if ((img.getAttribute("loading") ?? "").toLowerCase() !== "lazy") return;

    if (mode === "eager") {
      if (!this.lazyRestore.has(img)) {
        this.lazyRestore.set(img, img.getAttribute("loading"));
      }
      img.setAttribute("loading", "eager");
    } else if (mode === "preload") {
      const url = resolveImageUrl(img);
      if (!url) return;
      try {
        const preload = new Image();
        preload.src = url;
        this.preloadRefs.set(img, preload);
      } catch {
        // Preloading is best-effort.
      }
    }
  }

  private restoreForceLoad(record: ImageRecord): void {
    const { img } = record;
    if (!isHtmlImage(img)) return;

    if (this.lazyRestore.has(img)) {
      const prior = this.lazyRestore.get(img) ?? null;
      this.lazyRestore.delete(img);
      if (prior === null) {
        img.removeAttribute("loading");
      } else {
        img.setAttribute("loading", prior);
      }
    }
    this.preloadRefs.delete(img);
  }

  private restoreAllLazy(): void {
    for (const [img, prior] of [...this.lazyRestore]) {
      if (prior === null) {
        img.removeAttribute("loading");
      } else {
        img.setAttribute("loading", prior);
      }
    }
    this.lazyRestore.clear();
    this.preloadRefs.clear();
  }

  private cancelDecodeTimers(): void {
    for (const timer of this.decodeTimers) {
      clearTimeout(timer);
    }
    this.decodeTimers.clear();
  }

  private settle(record: ImageRecord, initialKind: "load" | "error"): void {
    if (this.disposed) return;
    if (record.settled) return;
    if (this.records.get(record.img) !== record) return;

    let kind = initialKind;
    let forcedCode = 0;

    // Chrome fires `load` for 204 No Content images. When resource timing
    // exposes the status, report it as a failure instead of a load.
    if (
      kind === "load" &&
      isHtmlImage(record.img) &&
      this.statusStrategy() !== "off"
    ) {
      const url = resolveImageUrl(record.img) || record.url;
      if (url && timingStatus(url) === 204) {
        kind = "error";
        forcedCode = 204;
      }
    }

    record.settled = true;
    record.settleSeq = ++this.settleCounter;
    this.detachHandlers(record);
    this.restoreForceLoad(record);

    // Record what actually settled. `currentSrc` may not have been
    // resolved when the record was created (for example `<picture>`
    // selection), so capture it now for later source-change detection.
    const settledUrl = resolveImageUrl(record.img) || record.url;
    if (settledUrl) record.url = settledUrl;
    const settledSelected = selectedSource(record.img);
    if (settledSelected) record.selectedUrl = settledSelected;

    if (kind === "error") {
      const url = record.url;
      const failure: ImageFailure = {
        code: forcedCode,
        url,
        kind: record.kind,
      };
      if (forcedCode > 0) {
        failure.codeSource = "timing";
      }
      if (this.opt("includeImageInFailures") === true) {
        failure.image = record.img;
      }
      record.failure = failure;

      if (forcedCode === 0) {
        const generation = this.generation;
        this.resolveFailureStatus(record, generation);
      }
    }

    this.emit();
  }

  private resolveFailureStatus(record: ImageRecord, generation: number): void {
    const strategy = this.statusStrategy();
    if (strategy === "off") return;

    const timing = timingStatus(record.url);
    if (timing > 0) {
      this.applyFailureCode(record, generation, timing, "timing");
      return;
    }

    if (strategy === "timing") return;

    if (strategy === "custom") {
      const resolver = this.opt("resolveStatus");
      if (typeof resolver !== "function") return;
      this.enqueueProbe(async () => {
        if (this.disposed || generation !== this.generation) return;
        const code = await this.runCustomResolver(
          resolver,
          record.url,
          this.pendingSignal(),
          this.resolverTimeout(),
        );
        this.applyFailureCode(record, generation, code, "custom");
      });
      return;
    }

    const target = parseFetchableUrl(record.url);
    if (!target || typeof AbortController !== "function") return;

    this.enqueueProbe(async () => {
      if (this.disposed || generation !== this.generation) return;
      const code = await probeStatus(target, this.pendingSignal());
      this.applyFailureCode(record, generation, code, "probe");
    });
  }

  private resolverTimeout(): number {
    const raw = this.opt("resolveStatusTimeout");
    if (raw === undefined) return DEFAULT_RESOLVER_TIMEOUT_MS;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
    return raw;
  }

  /**
   * Run the caller's status resolver with a per-call abort signal and an
   * optional deadline. Racing the resolver promise (not just aborting the
   * signal) guarantees the probe slot is released even when the resolver
   * ignores its signal and never settles. Late results are ignored.
   */
  private async runCustomResolver(
    resolver: ResolveStatusFn,
    url: string,
    parentSignal: AbortSignal,
    timeoutMs: number,
  ): Promise<number> {
    type Outcome =
      | { kind: "value"; raw: unknown }
      | { kind: "timeout" }
      | { kind: "aborted" };

    const controller = new AbortController();
    const task = Promise.resolve()
      .then(() => {
        const context: ResolveStatusContext = { url, signal: controller.signal };
        return resolver(context);
      })
      .catch(() => undefined);

    let timer: ReturnType<typeof setTimeout> | null = null;
    let finishAbort: (() => void) | null = null;

    const onParentAbort = () => {
      controller.abort();
      finishAbort?.();
    };

    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }

    const outcome = new Promise<Outcome>((resolve) => {
      let settled = false;
      const done = (result: Outcome): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      finishAbort = () => done({ kind: "aborted" });
      if (parentSignal.aborted) {
        done({ kind: "aborted" });
        return;
      }

      void task.then((raw) => done({ kind: "value", raw }));
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          controller.abort();
          done({ kind: "timeout" });
        }, timeoutMs);
      }
    });

    try {
      const result = await outcome;
      if (result.kind !== "value") return 0;
      const raw = result.raw;
      return typeof raw === "number" && Number.isInteger(raw) && raw >= 100 && raw <= 599
        ? raw
        : 0;
    } finally {
      if (timer !== null) clearTimeout(timer);
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }

  private maxConcurrentProbes(): number {
    const raw = this.opt("maxConcurrentProbes") ?? DEFAULT_MAX_PROBES;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_MAX_PROBES;
    return Math.max(1, Math.floor(raw));
  }

  /** Bound concurrent probes so failure bursts cannot flood the network. */
  private enqueueProbe(task: () => Promise<void>): void {
    const run = () => {
      if (this.disposed) return;
      this.activeProbes += 1;
      void task()
        .catch(() => {})
        .finally(() => {
          this.activeProbes -= 1;
          this.drainProbes();
        });
    };
    this.probeQueue.push(run);
    this.drainProbes();
  }

  private drainProbes(): void {
    const max = this.maxConcurrentProbes();
    while (!this.disposed && this.activeProbes < max && this.probeQueue.length > 0) {
      this.probeQueue.shift()?.();
    }
  }

  private applyFailureCode(
    record: ImageRecord,
    generation: number,
    code: number,
    source: "timing" | "probe" | "custom",
  ): void {
    if (code <= 0) return;
    if (this.disposed || generation !== this.generation) return;
    if (this.records.get(record.img) !== record || !record.failure) return;

    record.failure.code = code;
    record.failure.codeSource = source;
    this.emit();
  }

  private pendingSignal(): AbortSignal {
    if (!this.pendingAbort) {
      this.pendingAbort = new AbortController();
    }
    return this.pendingAbort.signal;
  }

  private abortPending(): void {
    this.probeQueue.length = 0;
    this.pendingAbort?.abort();
    this.pendingAbort = null;
  }

  private removeRecord(img: TrackedImage, record: ImageRecord): void {
    this.detachHandlers(record);
    this.restoreForceLoad(record);
    this.records.delete(img);
  }

  private clearRecords(): void {
    for (const [img, record] of [...this.records]) {
      this.removeRecord(img, record);
    }
  }

  private detachHandlers(record: ImageRecord): void {
    const { img, onLoad, onError } = record;
    if (onLoad) img.removeEventListener("load", onLoad);
    if (onError) img.removeEventListener("error", onError);
    record.onLoad = undefined;
    record.onError = undefined;
  }

  private teardownContainer(): void {
    for (const observer of this.observers.values()) {
      observer.disconnect();
    }
    this.observers.clear();
    for (const off of this.iframeUnlisteners.values()) {
      off();
    }
    this.iframeUnlisteners.clear();
    this.cancelInitialTimer();
    this.cancelRecheck();
    this.abortPending();
    this.cancelDecodeTimers();
    this.restoreAllLazy();
    this.clearRecords();
    this.releaseSubscriptions();
  }

  private runBatch(task: () => void): void {
    this.batchDepth += 1;
    try {
      task();
    } finally {
      this.batchDepth -= 1;
    }
    if (this.batchDepth === 0) this.emit();
  }

  private emit(): void {
    if (this.disposed || this.scheduled || this.batchDepth > 0) return;
    this.scheduled = true;
    const schedule = this.config.schedule ?? defaultSchedule;
    schedule(() => {
      this.scheduled = false;
      if (this.disposed) return;
      this.flush();
    });
  }

  private flush(): void {
    const next = this.snapshot();
    if (snapshotsEqual(this.lastSnapshot, next)) return;

    const previous = this.lastSnapshot;
    this.lastSnapshot = next;
    this.config.onChange(next);

    if (next.status === "done" && previous.status !== "done") {
      this.opt("onSettled")?.(next);
    }
  }

  private snapshot(): ImagesTrackerSnapshot {
    let settled = 0;
    let deferred = 0;
    const settledFailures: Array<{ seq: number; failure: ImageFailure }> = [];

    for (const record of this.records.values()) {
      if (!record.settled) {
        if (record.kind === "svg-image") {
          deferred += 1;
        } else if (
          (record.img.getAttribute("loading") ?? "").toLowerCase() === "lazy"
        ) {
          deferred += 1;
        }
        continue;
      }
      settled += 1;
      // Copy so later status resolution cannot mutate an emitted snapshot.
      if (record.failure) {
        settledFailures.push({ seq: record.settleSeq, failure: { ...record.failure } });
      }
    }

    // Most recent failures win the cap, in settle order.
    settledFailures.sort((a, b) => a.seq - b.seq);
    const failures = settledFailures.map((entry) => entry.failure);

    const limit = this.opt("failureLimit") ?? DEFAULT_FAILURE_LIMIT;
    const cappedFailures =
      limit <= 0
        ? []
        : failures.length > limit
          ? failures.slice(failures.length - limit)
          : failures;

    const total = this.records.size;
    let status: TrackerStatus;
    if (!this.container) {
      status = "idle";
    } else if (total === 0) {
      status = this.awaitingInitial && !this.hasSeenImages ? "initial" : "done";
    } else if (settled >= total) {
      status = "done";
    } else {
      status = "tracking";
    }

    return {
      status,
      total,
      settled,
      pending: total - settled,
      deferred,
      failures: cappedFailures,
    };
  }
}

function snapshotsEqual(
  a: ImagesTrackerSnapshot,
  b: ImagesTrackerSnapshot,
): boolean {
  if (a === b) return true;
  if (
    a.status !== b.status ||
    a.total !== b.total ||
    a.settled !== b.settled ||
    a.pending !== b.pending ||
    a.deferred !== b.deferred
  ) {
    return false;
  }
  if (a.failures.length !== b.failures.length) return false;

  for (let i = 0; i < a.failures.length; i += 1) {
    const x = a.failures[i];
    const y = b.failures[i];
    if (!x || !y) return false;
    if (
      x.code !== y.code ||
      x.url !== y.url ||
      x.kind !== y.kind ||
      x.codeSource !== y.codeSource ||
      x.image !== y.image
    ) {
      return false;
    }
  }
  return true;
}
