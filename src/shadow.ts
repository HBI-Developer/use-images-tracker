type ShadowRootListener = (root: ShadowRoot) => void;
type AttachShadowFn = Element["attachShadow"];

const listeners = new Set<ShadowRootListener>();
let originalAttachShadow: AttachShadowFn | null = null;
let patchedAttachShadow: AttachShadowFn | null = null;

/**
 * Subscribe to shadow roots attached while subscribed. Refcounted: the
 * `Element.prototype.attachShadow` wrapper is installed on the first
 * subscriber and removed when the last one leaves.
 *
 * Only roots attached after subscribing are reported (including closed
 * roots). The wrapper is restored only if it is still ours, so other code
 * patching `attachShadow` is not clobbered.
 */
export function subscribeShadowRoots(listener: ShadowRootListener): () => void {
  if (typeof Element === "undefined") {
    return () => {};
  }

  installPatch();
  listeners.add(listener);

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    listeners.delete(listener);
    if (listeners.size === 0) uninstallPatch();
  };
}

function installPatch(): void {
  if (patchedAttachShadow) return;

  const proto = Element.prototype;
  const original = proto.attachShadow;
  if (typeof original !== "function") return;

  const wrapper = function (
    this: Element,
    init: ShadowRootInit,
  ): ShadowRoot {
    const root = original.call(this, init);
    for (const listener of [...listeners]) {
      try {
        listener(root);
      } catch {
        // A failing subscriber must not break attachShadow.
      }
    }
    return root;
  };

  originalAttachShadow = original;
  patchedAttachShadow = wrapper as AttachShadowFn;
  proto.attachShadow = patchedAttachShadow;
}

function uninstallPatch(): void {
  const proto = Element.prototype;
  if (
    originalAttachShadow &&
    patchedAttachShadow &&
    proto.attachShadow === patchedAttachShadow
  ) {
    proto.attachShadow = originalAttachShadow;
  }
  originalAttachShadow = null;
  patchedAttachShadow = null;
}

/** @internal Test seam. */
export function shadowSubscriberCount(): number {
  return listeners.size;
}
