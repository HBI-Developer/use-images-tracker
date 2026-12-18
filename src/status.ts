const PROBE_TIMEOUT_MS = 5_000;
const MAX_TIMING_ENTRIES = 1_000;

/**
 * Bounded URL → response status map fed by one shared
 * `PerformanceObserver`. Makes status lookups O(1) and keeps resource
 * timing data available for images that finished before tracking started
 * (`buffered: true`).
 */
const timingStatusByUrl = new Map<string, number>();
let timingObserver: PerformanceObserver | null = null;
let timingObserverStarted = false;

function rememberTiming(entry: PerformanceEntry): void {
  const status = (entry as { responseStatus?: unknown }).responseStatus;
  if (typeof status !== "number" || !Number.isFinite(status) || status <= 0) {
    return;
  }
  const name = entry.name;
  if (!name) return;

  // Re-insert to mark as most recent.
  timingStatusByUrl.delete(name);
  timingStatusByUrl.set(name, status);

  while (timingStatusByUrl.size > MAX_TIMING_ENTRIES) {
    const oldest = timingStatusByUrl.keys().next().value;
    if (oldest === undefined) break;
    timingStatusByUrl.delete(oldest);
  }
}

function ensureTimingObserver(): void {
  if (timingObserverStarted) return;
  timingObserverStarted = true;
  if (typeof performance === "undefined") return;
  if (typeof PerformanceObserver !== "function") return;

  try {
    if (typeof performance.getEntriesByType === "function") {
      // Seed from entries already buffered before the observer existed.
      for (const entry of performance.getEntriesByType("resource")) {
        rememberTiming(entry);
      }
    }
    timingObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        rememberTiming(entry);
      }
    });
    timingObserver.observe({ type: "resource", buffered: true });
  } catch {
    // Fall back to direct performance queries.
    timingObserver?.disconnect();
    timingObserver = null;
  }
}

/** @internal Test seam: forget observed timing entries and observer state. */
export function resetTimingCache(): void {
  timingStatusByUrl.clear();
  timingObserver?.disconnect();
  timingObserver = null;
  timingObserverStarted = false;
}

/**
 * Read the HTTP status the browser already recorded for `url`.
 * Returns `0` when no entry exists or the status is not exposed
 * (typically cross-origin resources without `Timing-Allow-Origin`).
 */
export function timingStatus(url: string): number {
  if (typeof performance === "undefined" || typeof location === "undefined") {
    return 0;
  }

  let absolute: string;
  try {
    absolute = new URL(url, location.href).href;
  } catch {
    return 0;
  }

  ensureTimingObserver();
  const observed = timingStatusByUrl.get(absolute);
  if (observed !== undefined) return observed;

  if (typeof performance.getEntriesByName !== "function") {
    return 0;
  }
  const entries = performance.getEntriesByName(absolute, "resource");
  const last = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
  const status = (last as { responseStatus?: unknown } | undefined)?.responseStatus;
  return typeof status === "number" && Number.isFinite(status) && status > 0 ? status : 0;
}

/**
 * Parse `url` into a same-origin HTTP(S) target that is safe to probe.
 * Returns `null` for anything else (`data:`, `blob:`, cross-origin, invalid).
 */
export function parseFetchableUrl(url: string): URL | null {
  if (typeof location === "undefined") {
    return null;
  }

  let target: URL;
  try {
    target = new URL(url, location.href);
  } catch {
    return null;
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return null;
  }
  if (target.origin !== location.origin) {
    return null;
  }
  return target;
}

/**
 * Probe `target` with a same-origin ranged GET (`Range: bytes=0-0`) and
 * cancel the body right after headers. A ranged GET matches the failed
 * image's request semantics (unlike HEAD, which servers or auth proxies
 * may answer differently) while still avoiding a full body download.
 * Resolves to `0` on any failure.
 */
export async function probeStatus(target: URL, signal: AbortSignal): Promise<number> {
  if (typeof fetch !== "function") {
    return 0;
  }

  const linked = linkWithTimeout(signal, PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(target.href, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      // The probe is same-origin by construction. Match the <img> GET's
      // cookie context instead of guaranteeing a wrong 401/404 answer.
      credentials: "same-origin",
      redirect: "follow",
      cache: "no-store",
      signal: linked.signal,
    });

    // Headers are in; stop any body the server may have started streaming
    // (some servers ignore Range).
    try {
      await response.body?.cancel();
    } catch {
      // Body already closed / not streamable.
    }

    const status = response.status;
    // A protocol-specific rejection says nothing about the image GET.
    if (status === 405 || status === 501) {
      return 0;
    }
    // A redirect may have left the origin: never trust that status.
    if (response.url) {
      try {
        if (typeof location === "undefined") return 0;
        if (new URL(response.url).origin !== location.origin) return 0;
      } catch {
        return 0;
      }
    }
    // A partial-content reply means the resource exists and is readable:
    // the plain image GET would have been 200.
    if (status === 206) return 200;
    return status;
  } catch {
    return 0;
  } finally {
    linked.dispose();
  }
}

interface LinkedSignal {
  signal: AbortSignal;
  dispose: () => void;
}

/** Abort when the parent signal aborts or after `ms`, whichever comes first. */
function linkWithTimeout(signal: AbortSignal, ms: number): LinkedSignal {
  const controller = new AbortController();
  const onAbort = () => controller.abort();

  if (signal.aborted) {
    controller.abort();
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const timer = setTimeout(() => controller.abort(), ms);

  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    },
  };
}
