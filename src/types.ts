import type { RefCallback } from "react";

/** Any image element the tracker can follow. */
export type TrackedImage = HTMLImageElement | SVGImageElement;

/**
 * Lifecycle of a tracking session.
 * - `"idle"`: no container attached yet.
 * - `"initial"`: container attached but no image has been found yet;
 *   the empty-container decision is still pending.
 * - `"tracking"`: at least one tracked image has not settled.
 * - `"done"`: every tracked image settled (or the container is
 *   confirmed empty).
 */
export type TrackerStatus = "idle" | "initial" | "tracking" | "done";

/** What an empty container means before the first image appears. */
export type EmptyBehavior = "loaded" | "pending";

/** A single image that settled with an error. */
export interface ImageFailure {
  /**
   * HTTP status when it could be resolved, otherwise `0` (unknown).
   * Never a fabricated value.
   */
  code: number;
  /** Absolute URL of the failed image (`currentSrc` when available). */
  url: string;
  /**
   * Where `code` came from. `"timing"` is the browser's own resource
   * timing; `"probe"` is a best-effort same-origin ranged GET that can
   * disagree with the failed image request; `"custom"` comes from the
   * caller's `resolveStatus`. Absent while the code is unknown.
   */
  codeSource?: "timing" | "probe" | "custom";
  /** Which kind of image element failed. */
  kind: "img" | "svg-image";
  /** Present only when `includeImageInFailures` is enabled. */
  image?: TrackedImage;
}

/** Immutable view of the tracker state. */
export interface ImagesTrackerSnapshot {
  status: TrackerStatus;
  /** Number of images currently tracked. */
  total: number;
  /** Number of tracked images that have settled (loaded or errored). */
  settled: number;
  /** Number of tracked images still pending (`total - settled`). */
  pending: number;
  /**
   * Pending images that may never settle on their own: lazy `<img>`
   * elements (`loading="lazy"`) and SVG `<image>` elements.
   */
  deferred: number;
  /** Failures for tracked images, capped by `failureLimit`. */
  failures: ImageFailure[];
}

/** How HTTP status codes for failed images are resolved. */
export type ErrorStatusStrategy =
  | "off"
  | "timing"
  | "probe"
  | "custom"
  /** @deprecated alias for `"probe"`. */
  | "head";

/** Context passed to a custom status resolver. */
export interface ResolveStatusContext {
  /** Absolute URL of the failed image. */
  url: string;
  /** Aborted when tracking is reset, the image is dropped, or the tracker is disposed. */
  signal: AbortSignal;
}

/**
 * Caller-supplied HTTP status lookup for failed images (for example a
 * backend/proxy that can inspect cross-origin URLs). Return an HTTP status
 * 100–599, or `undefined`/`0` when unknown.
 */
export type ResolveStatusFn = (
  context: ResolveStatusContext,
) => number | undefined | Promise<number | undefined>;

export interface UseImagesTrackerOptions {
  /**
   * Reconcile automatically when images are added, removed, or their
   * `src`/`srcset`/`sizes` changes. Default: `true`.
   */
  observe?: boolean;
  /**
   * `"timing"` reads `PerformanceResourceTiming.responseStatus`;
   * `"probe"` additionally issues a same-origin ranged GET
   * (`Range: bytes=0-0`) when timing data is unavailable; `"custom"`
   * uses `resolveStatus`; `"off"` never resolves codes.
   * `"head"` is a deprecated alias for `"probe"`. Default: `"probe"`.
   */
  resolveErrorStatus?: ErrorStatusStrategy;
  /** Required for `resolveErrorStatus: "custom"`. */
  resolveStatus?: ResolveStatusFn;
  /**
   * Deadline in milliseconds for each `resolveStatus` call. On timeout the
   * resolver's signal is aborted, the probe slot is released, and `code`
   * stays `0`. `0` (or a non-finite/negative value) disables the deadline.
   * Default: `5000` (same as the built-in probe).
   */
  resolveStatusTimeout?: number;
  /**
   * Maximum concurrent probes / custom resolver calls. Default: `4`.
   */
  maxConcurrentProbes?: number;
  /**
   * Keep DOM nodes inside failure records. Default: `false`
   * (avoids retaining detached elements).
   */
  includeImageInFailures?: boolean;
  /**
   * Maximum number of failure records kept — the most recent ones, in
   * settle order. `0` disables them. Default: `100`.
   */
  failureLimit?: number;
  /** Called once per transition into the `"done"` state. */
  onSettled?: (snapshot: ImagesTrackerSnapshot) => void;
  /**
   * Meaning of an empty container before any image appears.
   * `"loaded"` (default): mirrors `done` once the initial scan task
   * completes with no images. `"pending"`: stays in `"initial"` until an
   * image appears (or `markReady()` is called), so `isLoaded` never
   * flashes true for data that has not rendered yet.
   */
  emptyBehavior?: EmptyBehavior;
  /**
   * Shadow DOM coverage. `"off"` (default) ignores shadow content.
   * `"open"` traverses open shadow roots. `"all"` also intercepts
   * `attachShadow` while the tracker is attached, so roots (including
   * closed ones) created afterwards are discovered immediately.
   * Closed roots created before attachment are reachable only through
   * `addRoot(root)`.
   */
  shadowDom?: "off" | "open" | "all";
  /**
   * @deprecated use `shadowDom: "open"` / `"off"`. When `shadowDom` is
   * absent, `true` maps to `"open"`.
   */
  includeShadowDom?: boolean;
  /**
   * Also track images inside same-origin iframes recursively. Cross-origin
   * frames are skipped. Default: `false`.
   */
  iframes?: boolean;
  /**
   * How to handle lazy `<img loading="lazy">` that may never load.
   * `"off"` (default) leaves them pending; `"eager"` sets `loading="eager"`
   * until the image settles (then restores the original attribute);
   * `"preload"` warms the URL with a detached `Image` without touching the
   * original element.
   */
  forceLoad?: "off" | "eager" | "preload";
  /**
   * Also track SVG `<image>` elements. They have no `complete`/
   * `naturalWidth`, so only images that settle after tracking starts are
   * followed. Default: `false`.
   */
  svgImages?: boolean;
  /**
   * Re-check image source selection on window resize (covers `sizes` and
   * `<source media>` changes). Default: `true`.
   */
  recheckOnResize?: boolean;
}

export interface UseImagesTrackerResult extends ImagesTrackerSnapshot {
  /** Attach to the container element: `<div ref={tracker}>`. */
  tracker: RefCallback<HTMLElement>;
  /** `true` when every tracked image has settled. */
  isLoaded: boolean;
  /** Reset state and re-scan the container. */
  repeating: () => void;
  /**
   * Confirm that an empty container is final. Only meaningful while
   * `status === "initial"` with `emptyBehavior: "pending"`; transitions
   * an empty container to `"done"`. No-op once images are tracked.
   */
  markReady: () => void;
  /**
   * Track an extra root (for example a closed shadow root created before
   * the hook attached). Images in it count toward `total`/`settled`.
   */
  addRoot: (root: ShadowRoot | Document | Element) => void;
  /** Drop all roots added through `addRoot`. */
  clearRoots: () => void;
}
