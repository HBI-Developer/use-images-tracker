import type { TrackedImage } from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const MAX_FRAME_DEPTH = 8;

export interface ScopeOptions {
  /** Traverse open shadow roots. */
  shadow?: boolean;
  /** Traverse same-origin iframe documents recursively. */
  iframes?: boolean;
  /** Include SVG `<image>` elements. */
  svgImages?: boolean;
  /** Additional roots to traverse (for example closed shadow roots). */
  extraRoots?: Iterable<Node>;
}

export interface ImageScope {
  images: TrackedImage[];
  /** Roots the scope was collected from (for observation). */
  roots: Node[];
  /** Same-origin / accessible iframe elements discovered in scope. */
  frames: HTMLIFrameElement[];
}

/** True for HTML `<img>` elements (realm-safe: works across iframes). */
export function isHtmlImage(node: Node): node is HTMLImageElement {
  const el = node as Element;
  return node.nodeType === 1 && el.localName === "img" && el.namespaceURI === XHTML_NS;
}

/** True for SVG `<image>` elements (realm-safe). */
export function isSvgImage(node: Node): node is SVGImageElement {
  const el = node as Element;
  return node.nodeType === 1 && el.localName === "image" && el.namespaceURI === SVG_NS;
}

export function isTrackedImage(node: Node): node is TrackedImage {
  return isHtmlImage(node) || isSvgImage(node);
}

export function imageKind(el: TrackedImage): "img" | "svg-image" {
  return isHtmlImage(el) ? "img" : "svg-image";
}

function svgHref(el: SVGImageElement): string {
  const animated = (el as unknown as { href?: { baseVal?: unknown } }).href;
  if (animated && typeof animated.baseVal === "string" && animated.baseVal) {
    return animated.baseVal;
  }
  return (
    el.getAttribute("href") ??
    safeGetAttributeNS(el, "http://www.w3.org/1999/xlink", "href") ??
    el.getAttribute("xlink:href") ??
    ""
  );
}

function safeGetAttributeNS(el: Element, ns: string, local: string): string | null {
  try {
    return el.getAttributeNS(ns, local);
  } catch {
    return null;
  }
}

function toAbsolute(value: string, el?: Element): string {
  let base: string | undefined;
  try {
    base = el?.ownerDocument?.baseURI;
  } catch {
    base = undefined;
  }
  if (!base && typeof location !== "undefined") base = location.href;
  if (!base) return value;
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}

/**
 * Collect `<img>` (optionally SVG `<image>`) elements inside `container`
 * and its extra/shadow/iframe roots.
 *
 * Closed shadow roots are never traversed unless supplied via
 * `extraRoots` (they expose no `shadowRoot`). Cross-origin iframe
 * documents are skipped. The returned `roots` lists every traversed root
 * so callers can observe each one — observing a host does not observe
 * inside its shadow root or an iframe document.
 */
export function collectScope(
  container: HTMLElement,
  options: ScopeOptions = {},
): ImageScope {
  const { shadow = false, iframes = false, svgImages = false } = options;
  const images: TrackedImage[] = [];
  const roots: Node[] = [];
  const frames: HTMLIFrameElement[] = [];
  const seenRoots = new Set<Node>();
  const seenImages = new Set<TrackedImage>();
  const seenFrames = new Set<HTMLIFrameElement>();
  const queue: Array<{ root: Node; depth: number }> = [
    { root: container, depth: 0 },
  ];

  if (options.extraRoots) {
    for (const root of options.extraRoots) {
      if (root) queue.push({ root, depth: 0 });
    }
  }

  const addImage = (node: Node): void => {
    if (!isTrackedImage(node)) return;
    if (!isHtmlImage(node) && !svgImages) return;
    if (seenImages.has(node)) return;
    seenImages.add(node);
    images.push(node);
  };

  while (queue.length > 0) {
    const { root, depth } = queue.shift() as { root: Node; depth: number };
    if (seenRoots.has(root)) continue;
    seenRoots.add(root);
    roots.push(root);

    addImage(root);

    const queryRoot = root as ParentNode;
    if (typeof queryRoot.querySelectorAll === "function") {
      const selector = svgImages ? "img, image" : "img";
      for (const node of Array.from(queryRoot.querySelectorAll(selector))) {
        addImage(node);
      }
    }

    if (shadow) {
      const rootEl = root as Element;
      if (rootEl.nodeType === 1 && rootEl.shadowRoot) {
        queue.push({ root: rootEl.shadowRoot, depth });
      }
      if (typeof queryRoot.querySelectorAll === "function") {
        for (const el of Array.from(queryRoot.querySelectorAll("*"))) {
          if (el.shadowRoot) queue.push({ root: el.shadowRoot, depth });
        }
      }
    }

    if (iframes && typeof queryRoot.querySelectorAll === "function") {
      for (const el of Array.from(queryRoot.querySelectorAll("iframe"))) {
        const frame = el as HTMLIFrameElement;
        if (!seenFrames.has(frame)) {
          seenFrames.add(frame);
          frames.push(frame);
        }
        if (depth >= MAX_FRAME_DEPTH) continue;
        const doc = safeContentDocument(frame);
        if (doc) queue.push({ root: doc, depth: depth + 1 });
      }
    }
  }

  return { images, roots, frames };
}

function safeContentDocument(frame: HTMLIFrameElement): Document | null {
  try {
    return frame.contentDocument ?? null;
  } catch {
    // Cross-origin frame: inaccessible.
    return null;
  }
}

/**
 * Return every tracked image inside `container`, in document order.
 * The container itself is included when it is an `<img>`.
 */
export function collectImages(
  container: HTMLElement,
  includeShadowDom = false,
): TrackedImage[] {
  return collectScope(container, { shadow: includeShadowDom }).images;
}

/** Identity of the source currently requested by an image. */
export function sourceKey(img: TrackedImage): string {
  if (isHtmlImage(img)) {
    return `${img.getAttribute("src") ?? ""}\u0000${img.getAttribute("srcset") ?? ""}\u0000${img.getAttribute("sizes") ?? ""}`;
  }
  return `${img.getAttribute("href") ?? ""}\u0000${safeGetAttributeNS(img, "http://www.w3.org/1999/xlink", "href") ?? img.getAttribute("xlink:href") ?? ""}`;
}

/** Whether the image actually points at a resource. */
export function hasSource(img: TrackedImage): boolean {
  if (isHtmlImage(img)) {
    const src = img.getAttribute("src");
    const srcset = img.getAttribute("srcset");
    return Boolean((src && src !== "") || (srcset && srcset !== ""));
  }
  const href = svgHref(img);
  return Boolean(href && href !== "");
}

/**
 * Best-effort URL of the resource the browser picked.
 * `currentSrc` is authoritative for `srcset`/`<picture>`; `src` is a fallback.
 */
export function resolveImageUrl(img: TrackedImage): string {
  if (isHtmlImage(img)) {
    return img.currentSrc || img.src || "";
  }
  const href = svgHref(img);
  return href ? toAbsolute(href, img) : "";
}

/**
 * The URL the browser actually selected for an `<img>` (`currentSrc`),
 * or `""` while selection has not resolved or is not applicable.
 */
export function selectedSource(img: TrackedImage): string {
  if (!isHtmlImage(img)) return "";
  return img.currentSrc || "";
}
