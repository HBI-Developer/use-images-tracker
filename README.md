<h1 align="center">use-images-tracker</h1>

<h3 align="center">A lightweight React Hook to track image load state inside any container</h3>

Know exactly when every `<img>` inside a tracked element has finished loading — or failed — without wiring manual `onLoad` / `onError` handlers on each image.

Built for developers who need reliable image-load orchestration in galleries, product grids, lazy layouts, and dynamic content without reinventing DOM event plumbing.

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="License" /></a>
  <a href="https://www.npmjs.com/package/use-images-tracker"><img src="https://img.shields.io/npm/v/use-images-tracker?style=for-the-badge&logo=npm&logoColor=fff" alt="npm version" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-%3E%3D16.8-61DAFB?style=for-the-badge&logo=react&logoColor=fff" alt="React" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-Ready-3178C6?style=for-the-badge&logo=typescript&logoColor=fff" alt="TypeScript" /></a>
  <a href="https://www.npmjs.com/package/use-images-tracker"><img src="https://img.shields.io/badge/Package-NPM-red?style=for-the-badge" alt="Package" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Library-React-61DAFB?style=flat-square&logo=react" alt="React" />
  <img src="https://img.shields.io/badge/Language-TypeScript-3178C6?style=flat-square&logo=typescript" alt="TypeScript" />
  <img src="https://img.shields.io/badge/API-DOM%20Events-orange?style=flat-square" alt="DOM" />
  <img src="https://img.shields.io/badge/Dependencies-Zero-blue?style=flat-square" alt="Zero Dependencies" />
</p>

[Install](#installation) · [Quick Start](#quick-start) · [API Reference](#api-reference) · [Report Bug](https://github.com/HBI-Developer/use-images-tracker/issues)

---

## Table of Contents

- [Overview](#overview)
- [Why This Hook](#why-this-hook)
- [Core Features](#core-features)
- [How It Works](#how-it-works)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [API Reference](#api-reference)
- [Examples](#examples)
- [Limitations](#limitations)
- [Migrating from 1.x to 2.0](#migrating-from-1x-to-20)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)
- [Support](#support)

---

## Overview

**use-images-tracker** is a zero-dependency React Hook that attaches to a container element and automatically monitors every `<img>` descendant inside it.

Attach a ref, render your images, and read `isLoaded` or progress counters (`total`, `settled`, `pending`) as images finish. Failed images are collected with real HTTP status codes so you can surface meaningful error UI.

The hook automatically watches the DOM for added, removed, or updated images — using native browser APIs with zero runtime dependencies.

---

## Why This Hook

Tracking image load state manually in React usually means:

- Adding `onLoad` / `onError` to every `<img>`
- Maintaining counters or Sets in component state
- Re-running logic when images are added, removed, or change `src`
- Handling already-cached images (including cached *broken* images)

`useImagesTracker` centralizes that logic into one hook call.

You focus on UI. The hook handles DOM discovery, event binding, cached-image detection, and failure reporting.

---

## Core Features

### Container-Scoped, Self-Updating Tracking

Attach `tracker` to any element. A `MutationObserver` keeps the tracked image set in sync automatically: added images start tracking, removed images stop counting, and images whose `src` or `srcset` changes are re-tracked from scratch.

### Smart Cached Image Support

Already-cached images (`image.complete === true`) are detected immediately without missing load events. When a cached image has `naturalWidth === 0`, the hook checks `decode()` to tell a broken cached image apart from a valid image without intrinsic dimensions (such as an SVG with only a `viewBox`).

### Honest Failure Reporting

When an image fails, the hook records `{ code, url, kind }`. `code` is the real HTTP status when available, and `0` when it cannot be determined — never a guessed `500`.

Status lookup works in two steps:

1. Reads `PerformanceResourceTiming.responseStatus` when the browser provides it (no extra network request).
2. Otherwise, optionally sends a lightweight same-origin ranged `GET` (`Range: bytes=0-0`) that cancels immediately after headers (`resolveErrorStatus: "probe"`), or calls your own `resolveStatus` function (`resolveErrorStatus: "custom"`).

### Accurate Progress Counters

`total`, `settled`, `pending`, and `deferred` are calculated directly from the current DOM instead of incrementing counters manually. React StrictMode double-effects, re-renders, and remounts never double-count.

### Shadow DOM, SVG, and Iframes

Out of the box, the hook tracks all `<img>` tags in the container, including responsive `<picture>` and `srcset` changes. You can also opt in to tracking SVG `<image>` elements, open or closed Shadow DOM roots, same-origin `<iframe>` documents, and lazy-loaded images.

### Zero Runtime Dependencies & SSR-Safe

Only `react` is required as a peer dependency. The package ships ESM, CommonJS, and TypeScript types, includes `"use client"` for React Server Components, and safely renders an idle state on the server before tracking starts on the client.

---

## How It Works

```
Container Attached (tracker callback ref)
      ↓
Scan Container (<img> + optional SVG <image>, Shadow DOM, iframes)
      ↓
For each image:
  ├── complete & naturalWidth > 0  → settled (loaded)
  ├── complete & naturalWidth = 0  → check decode() → loaded or failed
  └── pending                      → listen for load / error (once)
      ↓
On failure → resolve HTTP status (timing → optional probe / custom resolver)
      ↓
Update snapshot (isLoaded, status, total, settled, pending, deferred, failures)
```

A `MutationObserver` keeps the list up to date whenever images are added, removed, or have their source attributes changed.

---

## Installation

Using npm:

```bash
npm install use-images-tracker
```

Using yarn:

```bash
yarn add use-images-tracker
```

Using pnpm:

```bash
pnpm add use-images-tracker
```

**Peer dependency:** React `>=16.8.0` (Hooks support required).

---

## Quick Start

```tsx
import { useImagesTracker } from "use-images-tracker";

function Gallery() {
  const { tracker, isLoaded, total, settled, failures } = useImagesTracker();

  return (
    <div>
      <div ref={tracker}>
        <img src="/photo-1.jpg" alt="Photo 1" />
        <img src="/photo-2.jpg" alt="Photo 2" />
        <img src="/photo-3.jpg" alt="Photo 3" />
      </div>

      {isLoaded ? (
        <p>All images ready.</p>
      ) : (
        <p>
          Loading {settled}/{total}…
          {failures.length > 0 && ` (${failures.length} failed)`}
        </p>
      )}
    </div>
  );
}
```

Both named and default imports are supported (`import useImagesTracker from "use-images-tracker"`), as well as CommonJS:

```js
const { useImagesTracker } = require("use-images-tracker");
```

---

## API Reference

```ts
const {
  tracker,
  isLoaded,
  status,
  total,
  settled,
  pending,
  deferred,
  failures,
  repeating,
  markReady,
  addRoot,
  clearRoots,
} = useImagesTracker(options?);
```

### Return Members

| Member       | Type                                                  | Description |
| ------------ | ----------------------------------------------------- | ----------- |
| `tracker`    | `(node: HTMLElement \| null) => void`                 | Callback ref to attach to the container element that wraps your images. |
| `isLoaded`   | `boolean`                                             | `true` when every tracked image has finished (loaded or failed). |
| `status`     | `"idle" \| "initial" \| "tracking" \| "done"`         | Detailed lifecycle state (`isLoaded` is `status === "done"`). |
| `total`      | `number`                                              | Total number of images currently tracked. |
| `settled`    | `number`                                              | Number of tracked images that have loaded or failed. |
| `pending`    | `number`                                              | Number of tracked images still loading (`total - settled`). |
| `deferred`   | `number`                                              | Pending images that may not load on their own (`loading="lazy"` and SVG `<image>`). |
| `failures`   | `ImageFailure[]`                                      | Recent failure records in settle order (capped by `failureLimit`). |
| `repeating`  | `() => void`                                          | Clears state and re-scans the container immediately. |
| `markReady`  | `() => void`                                          | Marks an empty container as `"done"` when using `emptyBehavior: "pending"`. |
| `addRoot`    | `(root: ShadowRoot \| Document \| Element) => void`   | Manually track an extra root (such as a pre-existing closed shadow root). |
| `clearRoots` | `() => void`                                          | Removes all roots added via `addRoot`. |

**Lifecycle note:** When the container attaches, `status` starts as `"initial"`. If images are found, it moves to `"tracking"`. If the container is still empty after the initial scan, it moves to `"done"` — unless `emptyBehavior: "pending"` is set, in which case it waits until an image appears or you call `markReady()`.

### Options

| Option | Type | Default | Description |
| ------ | ---- | ------- | ----------- |
| `observe` | `boolean` | `true` | Automatically watch for added, removed, or updated images. |
| `resolveErrorStatus` | `"off" \| "timing" \| "probe" \| "custom"` | `"probe"` | How HTTP status codes are resolved for failed images. |
| `resolveStatus` | `(ctx: { url, signal }) => number \| undefined \| Promise<...>` | — | Custom status resolver used when `resolveErrorStatus` is `"custom"`. |
| `resolveStatusTimeout` | `number` | `5000` | Timeout in milliseconds for each `resolveStatus` call (`0` disables). |
| `maxConcurrentProbes` | `number` | `4` | Maximum number of simultaneous probes or custom resolver calls. |
| `includeImageInFailures` | `boolean` | `false` | Attach the DOM element (`image`) to each failure object. |
| `failureLimit` | `number` | `100` | Maximum number of recent failures to keep (`0` disables failure records). |
| `onSettled` | `(snapshot) => void` | — | Callback fired once each time `status` transitions to `"done"`. |
| `emptyBehavior` | `"loaded" \| "pending"` | `"loaded"` | Whether an empty container counts as `"done"` (`"loaded"`) or waits (`"pending"`). |
| `shadowDom` | `"off" \| "open" \| "all"` | `"off"` | Track images inside Shadow DOM (`"open"` or `"all"` including newly attached closed roots). |
| `includeShadowDom` | `boolean` | `false` | Deprecated alias for `shadowDom: "open"`. |
| `iframes` | `boolean` | `false` | Track images inside same-origin `<iframe>` documents (up to 8 levels deep). |
| `forceLoad` | `"off" \| "eager" \| "preload"` | `"off"` | Help `loading="lazy"` images load (`"eager"` temporarily switches the attribute; `"preload"` warms the URL). |
| `svgImages` | `boolean` | `false` | Also track SVG `<image>` elements. |
| `recheckOnResize` | `boolean` | `true` | Re-check responsive image selection (`sizes`, `<picture>`) on window resize. |

### Option Details

#### `observe` and `repeating`

- By default (`observe: true`), the hook watches for added/removed images and changes to `src`, `srcset`, `sizes`, `<source>` attributes, or SVG `href`. Unrelated attribute changes (like `<a href>`) are ignored.
- With `observe: false`, only the initial scan runs until you call `repeating()`. Calling `repeating()` also clears `failures` and re-scans immediately.

#### `resolveErrorStatus`, `resolveStatus`, `resolveStatusTimeout`, and `maxConcurrentProbes`

Choose how failed image status codes are resolved:

- `"off"`: Never resolve HTTP status codes (all failures report `code: 0`).
- `"timing"`: Only read `PerformanceResourceTiming.responseStatus` (zero network requests).
- `"probe"` *(default)*: Checks timing data first, then falls back to a same-origin ranged `GET` (`Range: bytes=0-0`, body canceled after headers). `206` is reported as `200`, `405`/`501` are treated as unknown (`0`), and `data:` / `blob:` / cross-origin URLs are never probed.
- `"custom"`: Checks timing data first, then calls your `resolveStatus({ url, signal })` function. Return an integer `100`–`599`; anything else leaves `code: 0`.
- `"head"`: Deprecated alias for `"probe"`.

Probes and custom resolvers share a queue limited by `maxConcurrentProbes` (default `4`). Each custom resolver call times out after `resolveStatusTimeout` ms (default `5000`); on timeout, its `signal` is aborted and `code` stays `0`.

#### `emptyBehavior` and `markReady`

- `"loaded"` *(default)*: An empty container becomes `isLoaded: true` right after the initial scan.
- `"pending"`: An empty container stays `isLoaded: false` (`status: "initial"`) until an image is added or you call `markReady()`. Useful when images are fetched asynchronously and you want to avoid a brief "loaded" flash.

#### `shadowDom`, `addRoot`, and `clearRoots`

- `"off"` *(default)*: Ignores Shadow DOM.
- `"open"`: Traverses open shadow roots recursively.
- `"all"`: Traverses open roots and also intercepts `Element.prototype.attachShadow` while attached so newly created closed shadow roots are tracked automatically.
- For closed shadow roots created *before* the tracker attached, pass them to `addRoot(root)`. Call `clearRoots()` to remove them.

#### `iframes`

- `iframes: true` recursively tracks images inside accessible same-origin `<iframe>` documents (up to 8 levels deep) and re-scans when an iframe reloads. Cross-origin iframes are skipped silently.

#### `forceLoad`

- `"off"` *(default)*: Leaves `loading="lazy"` images untouched.
- `"eager"`: Temporarily sets `loading="eager"` on pending lazy images and restores the original attribute once they settle or the tracker cleans up.
- `"preload"`: Preloads the image URL using a detached `Image` without modifying the DOM element.

#### `svgImages`

- SVG `<image>` elements do not expose `complete` or `naturalWidth`. When `svgImages: true`, the hook can only observe load/error events that happen *after* tracking starts. Pending SVG images are counted in `deferred`.

#### `recheckOnResize`

- When `true` *(default)*, a shared throttled window `resize` listener re-checks responsive image selection (`sizes` and `<picture><source media>`). If a container resizes without a window resize, call `repeating()`.

#### `failureLimit`, `includeImageInFailures`, and `onSettled`

- `failureLimit` (default `100`) keeps the most recent failures in settle order. `settled` still counts every failed image even if `failures` is capped.
- `includeImageInFailures: true` attaches the `image` DOM element to each failure record (off by default to avoid retaining DOM nodes in state).
- `onSettled(snapshot)` runs once each time the tracker enters `"done"`.

### Failure Object

| Field        | Type                                           | Description |
| ------------ | ---------------------------------------------- | ----------- |
| `code`       | `number`                                       | HTTP status code when known, or `0` if unknown. |
| `url`        | `string`                                       | Resolved URL (`currentSrc` if available, otherwise `src` or SVG `href`). |
| `kind`       | `"img" \| "svg-image"`                         | Element type that failed. |
| `codeSource` | `"timing" \| "probe" \| "custom" \| undefined` | Where `code` came from (`"probe"` is a best-effort ranged `GET`). |
| `image`      | `HTMLImageElement \| SVGImageElement \| undefined` | Reference to the failed element (only present when `includeImageInFailures: true`). |

---

## Examples

### Basic Loading Indicator

```tsx
import { useImagesTracker } from "use-images-tracker";

function ProductGrid({ urls }: { urls: string[] }) {
  const { tracker, isLoaded } = useImagesTracker();

  return (
    <>
      {!isLoaded && <div className="spinner" aria-busy="true" />}

      <div ref={tracker} className={isLoaded ? "visible" : "hidden"}>
        {urls.map((url) => (
          <img key={url} src={url} alt="" />
        ))}
      </div>
    </>
  );
}
```

### Error Handling

```tsx
import { useImagesTracker } from "use-images-tracker";

function GalleryWithErrors() {
  const { tracker, isLoaded, failures } = useImagesTracker();

  return (
    <div>
      <div ref={tracker}>
        <img src="/valid.jpg" alt="Valid" />
        <img src="/broken.jpg" alt="Broken" />
      </div>

      {isLoaded && failures.length > 0 && (
        <ul>
          {failures.map((failure) => (
            <li key={failure.url}>
              Failed: {failure.url} (HTTP {failure.code || "unknown"})
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

### Disabling Status Probes

If you do not want the hook to make any network requests when an image fails:

```tsx
useImagesTracker({ resolveErrorStatus: "timing" }); // performance timing only
useImagesTracker({ resolveErrorStatus: "off" });    // skip status resolution
```

### Custom Status Resolution

Cross-origin image failures usually hide their HTTP status from the browser. You can pass a custom resolver (for example, calling your own backend):

```tsx
useImagesTracker({
  resolveErrorStatus: "custom",
  resolveStatusTimeout: 5000, // default; set 0 to disable
  resolveStatus: async ({ url, signal }) => {
    const res = await fetch(`/api/image-status?url=${encodeURIComponent(url)}`, { signal });
    if (!res.ok) return undefined; // treated as unknown (code: 0)
    const { status } = await res.json();
    return status; // 100–599; anything else is ignored
  },
});
```

### SVG Images, Shadow DOM, and Iframes

```tsx
useImagesTracker({
  svgImages: true,      // also track SVG <image> elements
  shadowDom: "all",     // track open + newly attached closed shadow roots
  iframes: true,        // track same-origin iframe documents
  forceLoad: "preload", // warm lazy images without editing the DOM
});
```

To track a closed shadow root that already existed before the hook mounted:

```tsx
const { tracker, addRoot } = useImagesTracker();

useEffect(() => {
  addRoot(existingClosedRoot);
}, [addRoot]);
```

### Dynamic Content

DOM updates are tracked automatically, and `repeating()` is available when you want a manual reset (such as after a cache-busting URL swap):

```tsx
function DynamicGallery({ urls }: { urls: string[] }) {
  const { tracker, isLoaded, repeating } = useImagesTracker();

  useEffect(() => {
    repeating();
  }, [repeating, urls]);

  return (
    <div ref={tracker}>
      {urls.map((url) => (
        <img key={url} src={url} alt="" />
      ))}
      {!isLoaded && <span>Loading…</span>}
    </div>
  );
}
```

### Using Without React

The core tracker has no React dependency and can be used in vanilla TypeScript/JavaScript:

```ts
import { ImagesTracker } from "use-images-tracker";

const tracker = new ImagesTracker({
  onChange: (snapshot) => console.log(snapshot.status, snapshot.settled),
});

tracker.start(document.querySelector("#gallery")!);

// Clean up when done
tracker.dispose();
```

---

## Limitations

The hook tracks image elements currently reachable in the DOM. Keep these deliberate boundaries in mind:

### What Is Tracked

- Tracks `<img>` descendants (and the container itself if it is an `<img>`), plus optional SVG `<image>`, Shadow DOM, and same-origin iframes.
- **Not tracked:** CSS `background-image`, `<object>`, `<embed>`, `<video>` posters, cross-origin iframes, `<template>` contents (until cloned into the DOM), and pre-existing closed shadow roots not passed to `addRoot()`.

### Hidden & Lazy Images

- Hidden images (`display: none`, zero-size containers, or offscreen elements) are still tracked like visible ones.
- A `loading="lazy"` image that never scrolls near the viewport may never load, keeping `isLoaded` `false` and showing up in `pending` and `deferred`. Use `forceLoad` or conditionally mount hidden content if needed.
- Container size changes are not observed; the hook tracks image loading, not layout readiness.

### Failure Reporting & Caching

- `code: 0` means the HTTP status is unknown (common for cross-origin images without `Timing-Allow-Origin`, `data:`, and `blob:` URLs).
- Chrome fires `load` for `204 No Content` images; when `PerformanceResourceTiming` exposes `204` and status resolution is enabled, the hook reclassifies it as a `204` failure.
- When a cached image has `complete === true` and `naturalWidth === 0`, the hook uses `decode()` (with a 2 s timeout) to verify it. If `decode()` is unavailable or times out, it falls back to `naturalWidth`, which may misclassify valid images without intrinsic dimensions.
- The hook does not control browser caching; browsers may still serve memory-cached responses within the same document.

### Browser Support & SSR

- Requires React `>=16.8 <20`.
- Works in all modern browsers supporting `MutationObserver`, `PerformanceObserver`, and `AbortController` (with safe fallbacks when optional APIs are absent).
- During SSR, the hook returns an `idle` snapshot (`isLoaded: false`, `total: 0`) and begins tracking on the client after hydration.

---

## Migrating from 1.x to 2.0

Version 2.0 is a major release. Basic usage (`<div ref={tracker}>` and `isLoaded`) continues to work the same way, with several improvements and semantic updates:

| 1.x | 2.0 | Why |
| --- | --- | --- |
| `tracker` was a `RefObject` | `tracker` is a callback ref | Tracks late-mounted or replaced containers |
| No progress counters | `status`, `total`, `settled`, `pending`, `deferred` | Accurate loading progress UI |
| `failure.image` always attached | Off by default (`includeImageInFailures`) | Avoids retaining DOM nodes in state |
| `code: 500` on fetch failure | `code: 0` when unknown | No guessed status codes |
| `code` resolved from `image.src` | Uses `currentSrc` | Accurate for `srcset` and `<picture>` |
| Manual `repeating()` for new images | Automatic via `MutationObserver` | Dynamic content works out of the box |
| React only | `ImagesTracker` class exported | Usable outside React |
| `resolveErrorStatus: "head"` | `"probe"` (`"head"` kept as alias) | Ranged `GET` matches image requests better than `HEAD` |
| `codeSource: "head"` | `codeSource: "probe"` | Matches the new probe strategy |
| `includeShadowDom: true` | `shadowDom: "open"` (`includeShadowDom` kept as alias) | Supports new `"all"` mode |
| `ImageFailure.image: HTMLImageElement` | `TrackedImage` + `kind: "img" \| "svg-image"` | Supports SVG `<image>` |
| Cached `naturalWidth === 0` failed synchronously | Disambiguated asynchronously via `decode()` | Avoids false failures on dimension-less images |
| Chrome `204` reported as loaded | Reported as `204` failure when timing exposes it | Honest status reporting |

**New opt-in capabilities:** `resolveStatus`, `resolveStatusTimeout`, `maxConcurrentProbes`, `shadowDom: "all"`, `addRoot`/`clearRoots`, `iframes`, `forceLoad`, `svgImages`, `recheckOnResize`, `emptyBehavior`, `markReady`, `failureLimit`, and `onSettled`.

---

## Development

Clone the repository:

```bash
git clone https://github.com/HBI-Developer/use-images-tracker.git
cd use-images-tracker
```

Install dependencies and run checks:

```bash
pnpm install
pnpm typecheck    # TypeScript check
pnpm test         # Unit & hook tests (Vitest + jsdom)
pnpm build        # Build ESM, CJS, and types into dist/
pnpm test:browser # Cross-browser tests (Playwright)
```

Before running `pnpm test:browser` for the first time, install the Playwright browser engines:

```bash
pnpm exec playwright install --with-deps
```

### Project Structure

```
use-images-tracker/
├── src/
│   ├── index.ts              # Public exports
│   ├── use-images-tracker.ts # React hook binding
│   ├── controller.ts         # ImagesTracker state machine
│   ├── status.ts             # Timing, ranged-GET, and custom status resolution
│   ├── dom.ts                # DOM traversal and source helpers
│   ├── shadow.ts             # attachShadow interception for closed roots
│   ├── signals.ts            # Shared throttled resize listener
│   └── types.ts              # Public TypeScript types
├── test/
│   ├── controller.test.ts
│   ├── features.test.ts
│   ├── hook.test.tsx
│   └── browser/              # Playwright cross-browser test suite
├── playwright.config.ts
├── tsup.config.ts
├── vitest.config.ts
├── package.json
└── LICENSE
```

---

## Contributing

Contributions are welcome.

You can help by:

- Reporting bugs
- Suggesting features
- Improving documentation
- Submitting pull requests

### Workflow

```bash
git checkout -b feature/your-feature
# make changes
pnpm typecheck && pnpm test && pnpm build
git commit -m "feat: describe your change"
git push origin feature/your-feature
```

Then open a Pull Request on GitHub.

---

## License

This project is licensed under the [MIT License](LICENSE).

You are free to use, modify, and distribute this software commercially.

---

## Support

- [Open an issue](https://github.com/HBI-Developer/use-images-tracker/issues) for bugs or feature requests
- [View on npm](https://www.npmjs.com/package/use-images-tracker)
- [View source on GitHub](https://github.com/HBI-Developer/use-images-tracker)
