import { StrictMode, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  useImagesTracker,
  type ImageFailure,
  type ImagesTrackerSnapshot,
  type ResolveStatusFn,
  type UseImagesTrackerOptions,
  type UseImagesTrackerResult,
} from "../../../src/index";

interface ResolverStep {
  code?: number;
  delayMs?: number;
  hang?: boolean;
  reject?: boolean;
}

interface ResolverConfig {
  steps?: ResolverStep[];
}

interface FixtureConfig {
  options?: Record<string, unknown>;
  resolver?: ResolverConfig;
  strict?: boolean;
  html?: string;
  /** When false, the tracker callback ref is attached only via harness.attach(). */
  autoAttach?: boolean;
}

interface CleanFailure {
  code: number;
  url: string;
  codeSource?: ImageFailure["codeSource"];
  kind: ImageFailure["kind"];
}

interface CleanSnapshot {
  status: ImagesTrackerSnapshot["status"];
  total: number;
  settled: number;
  pending: number;
  deferred: number;
  failures: CleanFailure[];
  isLoaded: boolean;
}

interface ResolverCall {
  index: number;
  url: string;
  signal: AbortSignal;
  aborted: boolean;
}

interface Harness {
  api: UseImagesTrackerResult | null;
  attach: () => void;
  detach: () => void;
  setMounted: (value: boolean) => void;
  getSnapshot: () => CleanSnapshot;
  getTimeline: () => CleanSnapshot[];
  getSettledEvents: () => CleanSnapshot[];
  getResolverCalls: () => Array<{ index: number; url: string; aborted: boolean }>;
}

declare global {
  interface Window {
    __harness: Harness;
    __originalAttachShadow: Element["attachShadow"];
    __shadowHost?: HTMLElement;
    __addedRoot?: ShadowRoot;
    __addedHost?: HTMLElement;
    __container?: HTMLElement;
  }
}

const IDLE: CleanSnapshot = {
  status: "idle",
  total: 0,
  settled: 0,
  pending: 0,
  deferred: 0,
  failures: [],
  isLoaded: false,
};

const timeline: CleanSnapshot[] = [];
const settledEvents: CleanSnapshot[] = [];
const resolverCalls: ResolverCall[] = [];

let latest: CleanSnapshot = IDLE;
let lastTimelineJson = "";

function cleanSnapshot(snapshot: ImagesTrackerSnapshot): CleanSnapshot {
  return {
    status: snapshot.status,
    total: snapshot.total,
    settled: snapshot.settled,
    pending: snapshot.pending,
    deferred: snapshot.deferred,
    failures: snapshot.failures.map((failure) => ({
      code: failure.code,
      url: failure.url,
      ...(failure.codeSource ? { codeSource: failure.codeSource } : {}),
      kind: failure.kind,
    })),
    isLoaded: snapshot.status === "done",
  };
}

function recordTimeline(snapshot: ImagesTrackerSnapshot): void {
  const clean = cleanSnapshot(snapshot);
  const json = JSON.stringify(clean);
  if (json === lastTimelineJson) return;
  lastTimelineJson = json;
  timeline.push(clean);
}

function makeResolver(config: ResolverConfig | undefined): ResolveStatusFn {
  let callIndex = 0;
  return ({ url, signal }) => {
    const call: ResolverCall = {
      index: callIndex,
      url,
      signal,
      aborted: signal.aborted,
    };
    signal.addEventListener(
      "abort",
      () => {
        call.aborted = true;
      },
      { once: true },
    );
    resolverCalls.push(call);

    const steps = config?.steps ?? [];
    const step: ResolverStep =
      steps.length > 0
        ? (steps[Math.min(callIndex, steps.length - 1)] as ResolverStep)
        : { hang: true };
    callIndex += 1;

    if (step.hang) return new Promise<number | undefined>(() => {});
    const delay = typeof step.delayMs === "number" ? step.delayMs : 0;
    return new Promise<number | undefined>((resolve, reject) => {
      setTimeout(
        () => {
          if (step.reject) reject(new Error("fixture resolver rejected"));
          else resolve(step.code);
        },
        Math.max(0, delay),
      );
    });
  };
}

const harness: Harness = {
  api: null,
  attach: () => {},
  detach: () => {},
  setMounted: () => {},
  getSnapshot: () => latest,
  getTimeline: () => timeline,
  getSettledEvents: () => settledEvents,
  getResolverCalls: () =>
    resolverCalls.map((call) => ({
      index: call.index,
      url: call.url,
      aborted: call.signal.aborted || call.aborted,
    })),
};

window.__harness = harness;
window.__originalAttachShadow = Element.prototype.attachShadow;

function parseConfig(): FixtureConfig {
  const raw = new URLSearchParams(location.search).get("config");
  if (!raw) return {};
  try {
    return JSON.parse(raw) as FixtureConfig;
  } catch {
    return {};
  }
}

function Host({
  config,
  attached,
}: {
  config: FixtureConfig;
  attached: boolean;
}) {
  const resolverRef = useRef<ResolveStatusFn | null>(null);
  if (config.resolver && resolverRef.current === null) {
    resolverRef.current = makeResolver(config.resolver);
  }

  const options: UseImagesTrackerOptions = {
    ...((config.options ?? {}) as UseImagesTrackerOptions),
    onSettled: (snapshot) => {
      settledEvents.push(cleanSnapshot(snapshot));
    },
  };
  if (resolverRef.current) {
    options.resolveStatus = resolverRef.current;
    if (!options.resolveErrorStatus) options.resolveErrorStatus = "custom";
  }

  const result = useImagesTracker(options);
  const untrackedRef = useCallback(() => {}, []);

  harness.api = result;
  latest = cleanSnapshot(result);
  recordTimeline(result);

  return (
    <div
      id="container"
      ref={attached ? result.tracker : untrackedRef}
      dangerouslySetInnerHTML={{ __html: config.html ?? "" }}
    />
  );
}

function Root({ config }: { config: FixtureConfig }) {
  const [attached, setAttached] = useState(config.autoAttach !== false);
  const [mounted, setMounted] = useState(true);

  harness.attach = () => setAttached(true);
  harness.detach = () => setAttached(false);
  harness.setMounted = (value: boolean) => setMounted(value);

  const host = mounted ? <Host config={config} attached={attached} /> : null;
  return config.strict ? <StrictMode>{host}</StrictMode> : <>{host}</>;
}

const config = parseConfig();
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("fixture root element missing");

createRoot(rootElement).render(<Root config={config} />);
