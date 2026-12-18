type ResizeListener = () => void;

const listeners = new Set<ResizeListener>();
let attached = false;
let pendingFrame: number | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function fire(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One failing tracker must not block the rest.
    }
  }
}

function schedule(): void {
  if (pendingFrame !== null || pendingTimer !== null) return;
  if (typeof requestAnimationFrame === "function") {
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null;
      fire();
    });
  } else {
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      fire();
    }, 16);
  }
}

function cancelPending(): void {
  if (pendingFrame !== null) {
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(pendingFrame);
    }
    pendingFrame = null;
  }
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

/**
 * Shared, rAF-throttled window resize subscription. One listener is
 * attached regardless of how many trackers subscribe, and removed when
 * the last subscriber leaves.
 */
export function subscribeResize(listener: ResizeListener): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  listeners.add(listener);
  if (!attached) {
    attached = true;
    window.addEventListener("resize", schedule, { passive: true });
  }

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    listeners.delete(listener);
    if (listeners.size === 0 && attached) {
      attached = false;
      window.removeEventListener("resize", schedule);
      cancelPending();
    }
  };
}

/** @internal Test seam. */
export function resizeSubscriberCount(): number {
  return listeners.size;
}
