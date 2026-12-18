import { afterEach, describe, expect, it, vi } from "vitest";
import { ImagesTracker } from "../src/controller";
import { resetTimingCache } from "../src/status";
import type { ImagesTrackerSnapshot, UseImagesTrackerOptions } from "../src/types";

const SVG_NS = "http://www.w3.org/2000/svg";

const active: ImagesTracker[] = [];

function mount(markup: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = markup;
  document.body.appendChild(container);
  return container;
}

function createTracker(options: UseImagesTrackerOptions = {}) {
  const snapshots: ImagesTrackerSnapshot[] = [];
  const tracker = new ImagesTracker({
    onChange: (snapshot) => snapshots.push(snapshot),
    getOptions: () => options,
    schedule: (task) => task(),
  });
  active.push(tracker);
  return {
    tracker,
    snapshots,
    last: () => snapshots[snapshots.length - 1],
  };
}

function markCached(img: HTMLImageElement, naturalWidth: number): void {
  Object.defineProperty(img, "complete", { configurable: true, get: () => true });
  Object.defineProperty(img, "naturalWidth", {
    configurable: true,
    get: () => naturalWidth,
  });
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  for (const tracker of active.splice(0)) tracker.dispose();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetTimingCache();
});

describe("cached image decode disambiguation", () => {
  it("settles as loaded when decode() resolves", async () => {
    const container = mount(`<img src="/no-intrinsic.svg">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 0);
    Object.defineProperty(img, "decode", {
      configurable: true,
      value: () => Promise.resolve(),
    });

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });

    await tick();
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1, failures: [] });
  });

  it("settles as failed when decode() rejects", async () => {
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 0);
    Object.defineProperty(img, "decode", {
      configurable: true,
      value: () => Promise.reject(new Error("EncodingError")),
    });

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
    expect(last()?.failures).toEqual([
      { code: 0, url: "https://app.test/broken.png", kind: "img" },
    ]);
  });

  it("falls back to naturalWidth when decode() never settles", () => {
    vi.useFakeTimers();
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 0);
    Object.defineProperty(img, "decode", {
      configurable: true,
      value: () => new Promise<void>(() => {}),
    });

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()).toMatchObject({ status: "tracking", settled: 0 });

    vi.advanceTimersByTime(2_000);
    expect(last()).toMatchObject({ status: "done", settled: 1 });
    expect(last()?.failures).toHaveLength(1);
  });

  it("ignores late decode results after dispose", async () => {
    let resolveDecode: () => void = () => {};
    const container = mount(`<img src="/slow.svg">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 0);
    Object.defineProperty(img, "decode", {
      configurable: true,
      value: () => new Promise<void>((resolve) => (resolveDecode = resolve)),
    });

    const { tracker, snapshots } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    const count = snapshots.length;
    tracker.dispose();

    resolveDecode();
    await tick();

    expect(snapshots).toHaveLength(count);
  });
});

describe("source selection changes", () => {
  it("re-tracks when sizes changes", async () => {
    const container = mount(`<img src="/a.png" sizes="100vw">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 0);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()).toMatchObject({ status: "done", settled: 1 });
    expect(last()?.failures).toHaveLength(1);

    Object.defineProperty(img, "complete", { configurable: true, get: () => false });
    img.setAttribute("sizes", "50vw");
    await tick();

    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });
    expect(last()?.failures).toHaveLength(0);

    img.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });

  it("re-tracks when currentSrc changes without an attribute mutation", async () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    let current = "https://app.test/a.png";
    Object.defineProperty(img, "currentSrc", { configurable: true, get: () => current });
    markCached(img, 0);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()?.failures[0]?.url).toBe("https://app.test/a.png");

    Object.defineProperty(img, "complete", { configurable: true, get: () => false });
    current = "https://app.test/b.png";
    container.appendChild(document.createElement("span"));
    await tick();

    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });
    expect(last()?.failures).toHaveLength(0);
  });

  it("does not re-track when currentSrc resolves for the first time", async () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "currentSrc", {
      configurable: true,
      get: () => "https://app.test/a.png",
    });

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });

    container.appendChild(document.createElement("span"));
    await tick();
    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });

    img.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });

  it("re-checks on window resize", async () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    let current = "https://app.test/a.png";
    Object.defineProperty(img, "currentSrc", { configurable: true, get: () => current });
    markCached(img, 0);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()?.failures).toHaveLength(1);

    Object.defineProperty(img, "complete", { configurable: true, get: () => false });
    current = "https://app.test/b.png";
    window.dispatchEvent(new Event("resize"));
    await pause(50);

    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });
    expect(last()?.failures).toHaveLength(0);
  });

  it("skips resize re-checks when recheckOnResize is false", async () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    let current = "https://app.test/a.png";
    Object.defineProperty(img, "currentSrc", { configurable: true, get: () => current });
    markCached(img, 0);

    const { tracker, last } = createTracker({
      resolveErrorStatus: "off",
      recheckOnResize: false,
    });
    tracker.start(container);

    Object.defineProperty(img, "complete", { configurable: true, get: () => false });
    current = "https://app.test/b.png";
    window.dispatchEvent(new Event("resize"));
    await pause(50);

    expect(last()).toMatchObject({ status: "done", settled: 1 });
    expect(last()?.failures).toHaveLength(1);
  });
});

describe("204 No Content detection", () => {
  it("reports a load as failure when timing exposes 204", () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { responseStatus: 204 } as unknown as PerformanceEntry,
    ]);
    const container = mount(`<img src="/empty.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last } = createTracker({ resolveErrorStatus: "timing" });
    tracker.start(container);
    img.dispatchEvent(new Event("load"));

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
    expect(last()?.failures).toEqual([
      {
        code: 204,
        url: "https://app.test/empty.png",
        kind: "img",
        codeSource: "timing",
      },
    ]);
  });

  it("leaves 204 images loaded when status resolution is off", () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { responseStatus: 204 } as unknown as PerformanceEntry,
    ]);
    const container = mount(`<img src="/empty.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    img.dispatchEvent(new Event("load"));

    expect(last()).toMatchObject({ status: "done", settled: 1, failures: [] });
  });
});

describe("custom resolveStatus", () => {
  it("applies a valid status from the resolver", async () => {
    const seen: string[] = [];
    let signal: AbortSignal | undefined;
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last } = createTracker({
      resolveErrorStatus: "custom",
      resolveStatus: ({ url, signal: s }) => {
        seen.push(url);
        signal = s;
        return Promise.resolve(418);
      },
    });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));
    await tick();

    expect(seen).toEqual(["https://app.test/broken.png"]);
    expect(signal?.aborted).toBe(false);
    expect(last()?.failures[0]).toMatchObject({ code: 418, codeSource: "custom" });
  });

  it("ignores invalid resolver values", async () => {
    for (const value of [99, 600, 404.5, Number.NaN, "404", undefined]) {
      const container = mount(`<img src="/broken.png">`);
      const img = container.querySelector("img") as HTMLImageElement;
      const { tracker, last } = createTracker({
        resolveErrorStatus: "custom",
        resolveStatus: () => value as number | undefined,
      });
      tracker.start(container);
      img.dispatchEvent(new Event("error"));
      await tick();

      expect(last()?.failures[0]?.code).toBe(0);
      expect(last()?.failures[0]?.codeSource).toBeUndefined();
      tracker.dispose();
    }
  });

  it("aborts the resolver signal on dispose", async () => {
    let signal: AbortSignal | undefined;
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker } = createTracker({
      resolveErrorStatus: "custom",
      resolveStatus: ({ signal: s }) => {
        signal = s;
        return new Promise<number | undefined>(() => {});
      },
    });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));
    await tick();

    expect(signal?.aborted).toBe(false);
    tracker.dispose();
    expect(signal?.aborted).toBe(true);
  });

  it("is not called when timing data resolves the code", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { responseStatus: 404 } as unknown as PerformanceEntry,
    ]);
    const resolver = vi.fn(() => 500);
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, last } = createTracker({
      resolveErrorStatus: "custom",
      resolveStatus: resolver,
    });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));
    await tick();

    expect(resolver).not.toHaveBeenCalled();
    expect(last()?.failures[0]).toMatchObject({ code: 404, codeSource: "timing" });
  });

  it("times out a stuck resolver and frees the slot for queued work", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    let calls = 0;
    const container = mount(
      Array.from({ length: 6 }, (_, i) => `<img src="/p${i}.png">`).join(""),
    );
    const { tracker, last } = createTracker({
      resolveErrorStatus: "custom",
      maxConcurrentProbes: 2,
      resolveStatusTimeout: 1_000,
      // Ignores the abort signal and never settles.
      resolveStatus: ({ signal }) => {
        calls += 1;
        signals.push(signal);
        return new Promise<number | undefined>(() => {});
      },
    });
    tracker.start(container);
    for (const img of Array.from(container.querySelectorAll("img"))) {
      img.dispatchEvent(new Event("error"));
    }

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(4);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(6);
    expect(last()?.failures.every((f) => f.code === 0 && !f.codeSource)).toBe(true);
  });

  it("aborts the resolver signal at the deadline and ignores a late result", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let resolveLate: (value: number) => void = () => {};
    const container = mount(`<img src="/slow.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, last } = createTracker({
      resolveErrorStatus: "custom",
      resolveStatusTimeout: 1_000,
      resolveStatus: ({ signal: s }) => {
        signal = s;
        return new Promise<number | undefined>((resolve) => {
          resolveLate = resolve;
        });
      },
    });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));

    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(signal?.aborted).toBe(true);

    resolveLate(404);
    await vi.advanceTimersByTimeAsync(0);
    expect(last()?.failures[0]?.code).toBe(0);
    expect(last()?.failures[0]?.codeSource).toBeUndefined();
  });

  it("clears the deadline timer when the resolver settles first", async () => {
    vi.useFakeTimers();
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, last } = createTracker({
      resolveErrorStatus: "custom",
      resolveStatusTimeout: 1_000,
      resolveStatus: () => Promise.resolve(404),
    });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));

    await vi.advanceTimersByTimeAsync(0);
    expect(last()?.failures[0]?.code).toBe(404);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disables the deadline when resolveStatusTimeout is 0", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let calls = 0;
    const container = mount(`<img src="/slow.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker } = createTracker({
      resolveErrorStatus: "custom",
      resolveStatusTimeout: 0,
      resolveStatus: ({ signal: s }) => {
        calls += 1;
        signal = s;
        return new Promise<number | undefined>(() => {});
      },
    });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1);
    expect(signal?.aborted).toBe(false);
  });

  it("bounds concurrent resolver calls with maxConcurrentProbes", async () => {
    let activeCalls = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const container = mount(
      Array.from({ length: 6 }, (_, i) => `<img src="/p${i}.png">`).join(""),
    );
    const { tracker } = createTracker({
      resolveErrorStatus: "custom",
      maxConcurrentProbes: 2,
      resolveStatus: () => {
        activeCalls += 1;
        maxActive = Math.max(maxActive, activeCalls);
        return new Promise<number | undefined>((resolve) => {
          releases.push(() => {
            activeCalls -= 1;
            resolve(404);
          });
        });
      },
    });
    tracker.start(container);
    for (const img of Array.from(container.querySelectorAll("img"))) {
      img.dispatchEvent(new Event("error"));
    }

    await tick();
    expect(maxActive).toBe(2);
    expect(activeCalls).toBe(2);

    while (releases.length > 0) {
      releases.shift()?.();
      await tick();
    }
    expect(maxActive).toBe(2);
  });
});

describe("SVG <image> tracking", () => {
  it("ignores SVG images by default", async () => {
    const container = mount(`<svg><image href="/pic.svg"></image></svg>`);
    const { tracker, last } = createTracker();
    tracker.start(container);
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 0 });
  });

  it("tracks SVG images when svgImages is enabled", () => {
    const container = mount(`<svg><image href="/pic.svg"></image></svg>`);
    const svgImage = container.querySelector("image") as SVGImageElement;
    expect(svgImage.namespaceURI).toBe(SVG_NS);

    const { tracker, last } = createTracker({
      svgImages: true,
      resolveErrorStatus: "off",
    });
    tracker.start(container);
    expect(last()).toMatchObject({
      status: "tracking",
      total: 1,
      settled: 0,
      pending: 1,
      deferred: 1,
    });

    svgImage.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({
      status: "done",
      total: 1,
      settled: 1,
      pending: 0,
      deferred: 0,
      failures: [],
    });
  });

  it("reports SVG image failures with kind svg-image", async () => {
    const container = mount(`<svg><image href="/broken.svg"></image></svg>`);
    const svgImage = container.querySelector("image") as SVGImageElement;

    const { tracker, last } = createTracker({
      svgImages: true,
      resolveErrorStatus: "off",
    });
    tracker.start(container);
    svgImage.dispatchEvent(new Event("error"));
    await tick();

    expect(last()?.failures).toEqual([
      { code: 0, url: "https://app.test/broken.svg", kind: "svg-image" },
    ]);
  });

  it("re-tracks when href changes", async () => {
    const container = mount(`<svg><image href="/old.svg"></image></svg>`);
    const svgImage = container.querySelector("image") as SVGImageElement;

    const { tracker, last } = createTracker({
      svgImages: true,
      resolveErrorStatus: "off",
    });
    tracker.start(container);
    svgImage.dispatchEvent(new Event("error"));
    expect(last()?.failures).toHaveLength(1);

    svgImage.setAttribute("href", "/new.svg");
    await tick();
    expect(last()).toMatchObject({ status: "tracking", settled: 0 });
    expect(last()?.failures).toHaveLength(0);

    svgImage.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({ status: "done", settled: 1, failures: [] });
  });
});

describe("lazy forceLoad", () => {
  it("reports lazy pending images as deferred", () => {
    const container = mount(
      `<img src="/lazy.png" loading="lazy"><img src="/eager.png">`,
    );
    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);

    expect(last()).toMatchObject({
      status: "tracking",
      total: 2,
      settled: 0,
      pending: 2,
      deferred: 1,
    });
  });

  it("sets loading=eager and restores it on settle", () => {
    const container = mount(`<img src="/lazy.png" loading="lazy">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last } = createTracker({
      forceLoad: "eager",
      resolveErrorStatus: "off",
    });
    tracker.start(container);
    expect(img.getAttribute("loading")).toBe("eager");
    expect(last()).toMatchObject({ pending: 1, deferred: 0 });

    img.dispatchEvent(new Event("load"));
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(last()).toMatchObject({ status: "done", settled: 1 });
  });

  it("restores loading attribute on detach while still pending", () => {
    const container = mount(`<img src="/lazy.png" loading="lazy">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker } = createTracker({ forceLoad: "eager" });
    tracker.start(container);
    expect(img.getAttribute("loading")).toBe("eager");

    tracker.detach();
    expect(img.getAttribute("loading")).toBe("lazy");
  });

  it("preloads lazy images once without mutating them", async () => {
    const instances: Array<{ src: string }> = [];
    class FakeImage {
      src = "";
      constructor() {
        instances.push(this);
      }
    }
    vi.stubGlobal("Image", FakeImage);

    const container = mount(`<img src="/lazy.png" loading="lazy">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, last } = createTracker({
      forceLoad: "preload",
      resolveErrorStatus: "off",
    });
    tracker.start(container);

    expect(instances).toHaveLength(1);
    expect(instances[0]?.src).toBe("https://app.test/lazy.png");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(last()).toMatchObject({ pending: 1, deferred: 1 });

    container.appendChild(document.createElement("span"));
    await tick();
    expect(instances).toHaveLength(1);
  });
});

describe("shadow DOM modes and addRoot", () => {
  it("does not patch attachShadow by default", () => {
    const original = Element.prototype.attachShadow;
    const { tracker } = createTracker();
    tracker.start(mount(`<div id="host"></div>`));
    expect(Element.prototype.attachShadow).toBe(original);

    tracker.dispose();
    expect(Element.prototype.attachShadow).toBe(original);
  });

  it("discovers closed roots attached after start with shadowDom all", async () => {
    const container = mount(`<div id="host"></div>`);
    const host = container.querySelector("#host") as HTMLElement;
    const { tracker, last } = createTracker({
      shadowDom: "all",
      resolveErrorStatus: "off",
    });
    tracker.start(container);

    const root = host.attachShadow({ mode: "closed" });
    const img = document.createElement("img");
    img.setAttribute("src", "/closed.png");
    markCached(img, 10);
    root.appendChild(img);
    await tick();
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });

  it("keeps the attachShadow patch until the last tracker is disposed", () => {
    const original = Element.prototype.attachShadow;
    const first = createTracker({ shadowDom: "all" });
    const second = createTracker({ shadowDom: "all" });
    first.tracker.start(mount(`<div></div>`));
    second.tracker.start(mount(`<div></div>`));
    expect(Element.prototype.attachShadow).not.toBe(original);

    first.tracker.dispose();
    expect(Element.prototype.attachShadow).not.toBe(original);

    second.tracker.dispose();
    expect(Element.prototype.attachShadow).toBe(original);
  });

  it("tracks a closed root created before start via addRoot", async () => {
    const container = mount(`<div id="host"></div>`);
    const host = container.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "closed" });
    const img = document.createElement("img");
    img.setAttribute("src", "/pre.png");
    markCached(img, 10);
    root.appendChild(img);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.addRoot(root);
    tracker.start(container);
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });

    tracker.clearRoots();
    expect(last()).toMatchObject({ total: 0, status: "done" });
  });

  it("prunes added roots whose host leaves the document", async () => {
    const container = mount(`<div id="host"></div>`);
    const host = container.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "closed" });
    const img = document.createElement("img");
    img.setAttribute("src", "/gone.png");
    markCached(img, 10);
    root.appendChild(img);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.addRoot(root);
    tracker.start(container);
    expect(last()).toMatchObject({ total: 1, settled: 1 });

    host.remove();
    tracker.start(container);
    expect(last()).toMatchObject({ total: 0 });
  });
});

describe("same-origin iframes", () => {
  it("tracks images inside same-origin iframes when enabled", async () => {
    const container = mount(`<iframe></iframe>`);
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    const { tracker, last } = createTracker({
      iframes: true,
      resolveErrorStatus: "off",
    });
    tracker.start(container);

    const doc = frame.contentDocument as Document;
    const img = doc.createElement("img");
    img.setAttribute("src", "/frame.png");
    markCached(img, 0);
    doc.body.appendChild(img);
    await tick();
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
    expect(last()?.failures).toEqual([
      { code: 0, url: "https://app.test/frame.png", kind: "img" },
    ]);
  });

  it("ignores iframe content by default", async () => {
    const container = mount(`<iframe></iframe>`);
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);

    const doc = frame.contentDocument as Document;
    const img = doc.createElement("img");
    img.setAttribute("src", "/frame.png");
    markCached(img, 10);
    doc.body.appendChild(img);
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 0 });
  });

  it("skips iframes whose contentDocument throws", async () => {
    const container = mount(`<iframe></iframe>`);
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    Object.defineProperty(frame, "contentDocument", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });

    const { tracker, last } = createTracker({
      iframes: true,
      resolveErrorStatus: "off",
    });
    expect(() => tracker.start(container)).not.toThrow();
    await tick();
    expect(last()).toMatchObject({ status: "done", total: 0 });
  });

  it("removes iframe load listeners on dispose", () => {
    const container = mount(`<iframe></iframe>`);
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    const { tracker } = createTracker({ iframes: true });
    tracker.start(container);

    const removeSpy = vi.spyOn(frame, "removeEventListener");
    tracker.dispose();

    expect(removeSpy).toHaveBeenCalledWith("load", expect.any(Function));
  });
});
