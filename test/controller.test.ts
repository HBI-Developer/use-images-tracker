import { afterEach, describe, expect, it, vi } from "vitest";
import { ImagesTracker } from "../src/controller";
import type { ImagesTrackerSnapshot, UseImagesTrackerOptions } from "../src/types";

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

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("ImagesTracker lifecycle", () => {
  it("reports idle before start", () => {
    const { tracker } = createTracker();
    expect(tracker.getSnapshot()).toEqual({
      status: "idle",
      total: 0,
      settled: 0,
      pending: 0,
      deferred: 0,
      failures: [],
    });
  });

  it("reports initial, then done after scanning a container without images", async () => {
    const { tracker, last } = createTracker();
    tracker.start(mount("<p>no images</p>"));
    expect(last()).toMatchObject({ status: "initial", total: 0, settled: 0, failures: [] });
    await tick();
    expect(last()).toMatchObject({ status: "done", total: 0, settled: 0, failures: [] });
  });

  it("returns to idle after detach", () => {
    const { tracker, last } = createTracker();
    tracker.start(mount("<p>no images</p>"));
    tracker.detach();
    expect(last()?.status).toBe("idle");
  });

  it("tracks a container that is not attached to the document", () => {
    const container = document.createElement("div");
    container.innerHTML = `<img src="/a.png">`;
    markCached(container.querySelector("img") as HTMLImageElement, 10);

    const { tracker, last } = createTracker();
    tracker.start(container);

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
    tracker.dispose();
  });

  it("is idempotent when started twice with the same container", () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 10);

    const { tracker, last } = createTracker();
    tracker.start(container);
    tracker.start(container);

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });
});

describe("ImagesTracker settling", () => {
  it("settles cached images exactly once", () => {
    const container = mount(`<img src="/a.png">`);
    markCached(container.querySelector("img") as HTMLImageElement, 10);

    const { tracker, last, snapshots } = createTracker();
    tracker.start(container);

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1, failures: [] });
    expect(snapshots).toHaveLength(1);
  });

  it("treats a complete image without pixels as a failure", () => {
    const container = mount(`<img src="/broken.png">`);
    markCached(container.querySelector("img") as HTMLImageElement, 0);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);

    const snapshot = last();
    expect(snapshot).toMatchObject({ status: "done", total: 1, settled: 1 });
    expect(snapshot?.failures).toEqual([
      { code: 0, url: "https://app.test/broken.png", kind: "img" },
    ]);
  });

  it("tracks pending images until load", () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last } = createTracker();
    tracker.start(container);
    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });

    img.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1, failures: [] });
  });

  it("records an error once and ignores a later load", () => {
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last, snapshots } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));

    const afterError = snapshots.length;
    expect(last()).toMatchObject({ status: "done", settled: 1 });
    expect(last()?.failures).toHaveLength(1);

    img.dispatchEvent(new Event("load"));
    expect(snapshots).toHaveLength(afterError);
    expect(last()?.failures).toHaveLength(1);
  });

  it("ignores a load that follows an error on the same tick", () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker, last } = createTracker();
    tracker.start(container);
    img.dispatchEvent(new Event("load"));
    img.dispatchEvent(new Event("error"));

    expect(last()).toMatchObject({ status: "done", settled: 1, failures: [] });
  });

  it("uses currentSrc for the reported failure url", () => {
    const container = mount(`<img srcset="/a@2x.png 2x">`);
    const img = container.querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "currentSrc", {
      configurable: true,
      get: () => "https://app.test/a@2x.png",
    });
    markCached(img, 0);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);

    expect(last()?.failures[0]?.url).toBe("https://app.test/a@2x.png");
  });

  it("caps failure records", () => {
    const container = mount(
      `<img src="/1.png"><img src="/2.png"><img src="/3.png">`,
    );
    container.querySelectorAll("img").forEach((img) => markCached(img, 0));

    const { tracker, last } = createTracker({
      resolveErrorStatus: "off",
      failureLimit: 2,
    });
    tracker.start(container);

    expect(last()?.failures).toHaveLength(2);
    expect(last()?.total).toBe(3);
  });

  it("omits DOM nodes unless includeImageInFailures is enabled", () => {
    const container = mount(`<img src="/broken.png">`);
    markCached(container.querySelector("img") as HTMLImageElement, 0);

    const withoutImages = createTracker({ resolveErrorStatus: "off" });
    withoutImages.tracker.start(container);
    expect(withoutImages.last()?.failures[0]).not.toHaveProperty("image");

    const withImages = createTracker({
      resolveErrorStatus: "off",
      includeImageInFailures: true,
    });
    withImages.tracker.start(container);
    expect(withImages.last()?.failures[0]?.image).toBe(
      container.querySelector("img"),
    );
  });

  it("skips images without a source", async () => {
    const container = mount(`<img alt="empty">`);
    const { tracker, last } = createTracker();
    tracker.start(container);
    await tick();
    expect(last()).toMatchObject({ status: "done", total: 0 });
  });
});

describe("ImagesTracker observation", () => {
  it("picks up added images and settles after removal", async () => {
    const container = mount(`<img src="/a.png">`);
    markCached(container.querySelector("img") as HTMLImageElement, 10);

    const { tracker, last } = createTracker();
    tracker.start(container);
    expect(last()).toMatchObject({ status: "done", total: 1 });

    const added = document.createElement("img");
    added.setAttribute("src", "/b.png");
    container.appendChild(added);
    await tick();

    expect(last()).toMatchObject({ status: "tracking", total: 2, settled: 1 });

    added.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({ status: "done", total: 2, settled: 2 });
  });

  it("finishes when a pending image is removed", async () => {
    const container = mount(`<img src="/a.png"><img src="/b.png">`);
    markCached(container.querySelector("img") as HTMLImageElement, 10);
    const pending = container.querySelectorAll("img")[1] as HTMLImageElement;

    const { tracker, last } = createTracker();
    tracker.start(container);
    expect(last()).toMatchObject({ status: "tracking", total: 2, settled: 1 });

    pending.remove();
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });

  it("re-tracks an image whose src changes", async () => {
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 10);

    const { tracker, last } = createTracker();
    tracker.start(container);
    expect(last()?.status).toBe("done");

    Object.defineProperty(img, "complete", { configurable: true, get: () => false });
    img.setAttribute("src", "/b.png");
    await tick();

    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });

    img.dispatchEvent(new Event("load"));
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });

  it("does not observe when disabled", async () => {
    const container = mount(`<img src="/a.png">`);
    markCached(container.querySelector("img") as HTMLImageElement, 10);

    const { tracker, last } = createTracker({ observe: false });
    tracker.start(container);

    const added = document.createElement("img");
    added.setAttribute("src", "/b.png");
    container.appendChild(added);
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 1 });
  });

  it("re-scans on repeating and clears failures", () => {
    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    markCached(img, 0);

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);
    expect(last()?.failures).toHaveLength(1);

    Object.defineProperty(img, "complete", { configurable: true, get: () => false });
    tracker.repeating();

    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });
    expect(last()?.failures).toHaveLength(0);
  });
});

describe("ImagesTracker status resolution", () => {
  async function failOnce(
    url: string,
    options: UseImagesTrackerOptions,
  ): Promise<ImagesTrackerSnapshot | undefined> {
    const container = mount(`<img src="${url}">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, last } = createTracker(options);
    tracker.start(container);
    img.dispatchEvent(new Event("error"));
    await tick();
    return last();
  }

  it("uses performance timing data first", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { responseStatus: 404 } as unknown as PerformanceEntry,
    ]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "timing" });

    expect(snapshot?.failures[0]?.code).toBe(404);
    expect(snapshot?.failures[0]?.codeSource).toBe("timing");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("prefers timing data even with the head strategy", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([
      { responseStatus: 503 } as unknown as PerformanceEntry,
    ]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "head" });

    expect(snapshot?.failures[0]?.code).toBe(503);
    expect(snapshot?.failures[0]?.codeSource).toBe("timing");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("falls back to a same-origin ranged GET probe", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    const cancel = vi.fn(() => Promise.resolve());
    const fetchSpy = vi.fn(() =>
      Promise.resolve({
        status: 410,
        url: "https://app.test/broken.png",
        body: { cancel },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "probe" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.test/broken.png");
    expect(init).toMatchObject({
      method: "GET",
      headers: { Range: "bytes=0-0" },
      credentials: "same-origin",
      cache: "no-store",
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(snapshot?.failures[0]?.code).toBe(410);
    expect(snapshot?.failures[0]?.codeSource).toBe("probe");
  });

  it("maps a 206 partial response to 200", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ status: 206, url: "https://app.test/broken.png" })),
    );

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "probe" });

    expect(snapshot?.failures[0]?.code).toBe(200);
    expect(snapshot?.failures[0]?.codeSource).toBe("probe");
  });

  it("keeps the deprecated head strategy as a probe alias", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ status: 404, url: "https://app.test/broken.png" })),
    );

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "head" });

    expect(snapshot?.failures[0]?.code).toBe(404);
    expect(snapshot?.failures[0]?.codeSource).toBe("probe");
  });

  it("discards HEAD status when a redirect leaves the origin", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ status: 200, url: "https://other.test/x.png" })),
    );

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "head" });

    expect(snapshot?.failures[0]?.code).toBe(0);
    expect(snapshot?.failures[0]?.codeSource).toBeUndefined();
  });

  it("rejects HEAD-specific 405/501 instead of masking the GET status", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);

    for (const status of [405, 501]) {
      vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ status })));
      const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "head" });
      expect(snapshot?.failures[0]?.code).toBe(0);
    }
  });

  it("bounds concurrent HEAD probes", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);

    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise((resolve) => {
          releases.push(() => {
            active -= 1;
            resolve({ status: 404, url: "https://app.test/x.png" });
          });
        });
      }),
    );

    const container = mount(
      Array.from({ length: 10 }, (_, i) => `<img src="/p${i}.png">`).join(""),
    );
    const { tracker } = createTracker({ resolveErrorStatus: "head" });
    tracker.start(container);
    for (const img of Array.from(container.querySelectorAll("img"))) {
      img.dispatchEvent(new Event("error"));
    }

    await tick();
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(active).toBe(4);

    while (releases.length > 0) {
      releases.shift()?.();
      await tick();
    }

    expect(maxActive).toBeLessThanOrEqual(4);
    tracker.dispose();
  });

  it("drains queued probes on dispose", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);

    const releases: Array<() => void> = [];
    const fetchSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ status: 404, url: "https://app.test/x.png" }));
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const container = mount(
      Array.from({ length: 10 }, (_, i) => `<img src="/q${i}.png">`).join(""),
    );
    const { tracker } = createTracker({ resolveErrorStatus: "head" });
    tracker.start(container);
    for (const img of Array.from(container.querySelectorAll("img"))) {
      img.dispatchEvent(new Event("error"));
    }

    await tick();
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    tracker.dispose();
    while (releases.length > 0) {
      releases.shift()?.();
      await tick();
    }

    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it("never probes cross-origin or non-http sources", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await failOnce("https://cdn.test/broken.png", { resolveErrorStatus: "head" });
    await failOnce("data:image/png;base64,AAAA", { resolveErrorStatus: "head" });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not fetch when the strategy is off", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const snapshot = await failOnce("/broken.png", { resolveErrorStatus: "off" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(snapshot?.failures[0]?.code).toBe(0);
  });

  it("emits a new snapshot when the failure status resolves", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ status: 404 })));

    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const snapshots: ImagesTrackerSnapshot[] = [];
    const tracker = new ImagesTracker({
      onChange: (snapshot) => snapshots.push(snapshot),
      getOptions: () => ({ resolveErrorStatus: "head" }),
    });

    tracker.start(container);
    img.dispatchEvent(new Event("error"));
    await tick();

    expect(snapshots.map((snapshot) => snapshot.failures[0]?.code)).toEqual([0, 404]);
    tracker.dispose();
  });

  it("discards status results after dispose", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    let resolveFetch: (value: { status: number }) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<{ status: number }>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, snapshots } = createTracker({ resolveErrorStatus: "head" });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));

    const afterError = snapshots.length;
    tracker.dispose();

    resolveFetch({ status: 404 });
    await tick();

    expect(snapshots).toHaveLength(afterError);
    expect(snapshots[snapshots.length - 1]?.failures[0]?.code).toBe(0);
  });

  it("discards status results from a previous generation", async () => {
    vi.spyOn(performance, "getEntriesByName").mockReturnValue([]);
    let resolveFetch: (value: { status: number }) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<{ status: number }>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    const container = mount(`<img src="/broken.png">`);
    const img = container.querySelector("img") as HTMLImageElement;
    const { tracker, last } = createTracker({ resolveErrorStatus: "head" });
    tracker.start(container);
    img.dispatchEvent(new Event("error"));

    tracker.repeating();
    resolveFetch({ status: 404 });
    await tick();

    expect(last()?.failures).toHaveLength(0);
  });
});

describe("ImagesTracker onSettled", () => {
  it("fires once per transition into done", async () => {
    const onSettled = vi.fn();
    const container = mount(`<img src="/a.png">`);
    const img = container.querySelector("img") as HTMLImageElement;

    const { tracker } = createTracker({ resolveErrorStatus: "off", onSettled });
    tracker.start(container);
    expect(onSettled).not.toHaveBeenCalled();

    img.dispatchEvent(new Event("load"));
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ status: "done", total: 1 });

    tracker.repeating();
    img.dispatchEvent(new Event("load"));
    expect(onSettled).toHaveBeenCalledTimes(2);
  });
});

describe("ImagesTracker initial state & emptyBehavior", () => {
  it("never reports done when an image arrives within the decision task", async () => {
    const container = mount("");
    const { tracker, snapshots, last } = createTracker();
    tracker.start(container);
    expect(last()?.status).toBe("initial");

    const img = document.createElement("img");
    img.setAttribute("src", "/late.png");
    container.appendChild(img);
    markCached(img, 10);
    await tick();
    await tick();

    expect(snapshots.filter((s) => s.status === "done" && s.total === 0)).toHaveLength(0);
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1 });
  });

  it("stays initial with emptyBehavior pending until markReady", async () => {
    const container = mount("<p>empty</p>");
    const { tracker, last } = createTracker({ emptyBehavior: "pending" });
    tracker.start(container);
    await tick();
    await tick();
    expect(last()?.status).toBe("initial");

    tracker.markReady();
    expect(last()).toMatchObject({ status: "done", total: 0 });
  });

  it("leaves initial for tracking when the first image appears (pending mode)", async () => {
    const container = mount("");
    const { tracker, last } = createTracker({ emptyBehavior: "pending" });
    tracker.start(container);
    await tick();
    expect(last()?.status).toBe("initial");

    const img = document.createElement("img");
    img.setAttribute("src", "/first.png");
    container.appendChild(img);
    await tick();

    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });
  });

  it("markReady is a no-op once images are tracked", async () => {
    const container = mount(`<img src="/a.png">`);
    const { tracker, last } = createTracker({ emptyBehavior: "pending" });
    tracker.start(container);
    tracker.markReady();
    await tick();
    expect(last()).toMatchObject({ status: "tracking", total: 1, settled: 0 });
  });
});

describe("ImagesTracker shadow DOM", () => {
  function mountShadow(markCachedWidth = 10) {
    const container = mount(`<div id="host"></div><img src="/light.png">`);
    const host = container.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<img src="/shadow.png">`;
    const shadowImg = root.querySelector("img") as HTMLImageElement;
    markCached(shadowImg, markCachedWidth);
    markCached(container.querySelector("img") as HTMLImageElement, 10);
    return { container, host, root, shadowImg };
  }

  it("excludes shadow images by default", async () => {
    const { container } = mountShadow();
    const { tracker, last } = createTracker();
    tracker.start(container);
    await tick();
    expect(last()).toMatchObject({ status: "done", total: 1, settled: 1, failures: [] });
  });

  it("includes open shadow images when includeShadowDom is enabled", async () => {
    const { container } = mountShadow();
    const { tracker, last } = createTracker({ includeShadowDom: true });
    tracker.start(container);
    await tick();
    expect(last()).toMatchObject({ status: "done", total: 2, settled: 2, failures: [] });
  });

  it("reports shadow failures only when included", async () => {
    const { container } = mountShadow(0);
    const excluded = createTracker({ resolveErrorStatus: "off" });
    excluded.tracker.start(container);
    await tick();
    expect(excluded.last()?.failures).toHaveLength(0);

    const included = createTracker({ resolveErrorStatus: "off", includeShadowDom: true });
    included.tracker.start(container);
    await tick();
    expect(included.last()).toMatchObject({ total: 2, settled: 2 });
    expect(included.last()?.failures.map((f) => f.url)).toEqual(["https://app.test/shadow.png"]);
  });

  it("picks up images added inside an included shadow root", async () => {
    const { container, root } = mountShadow();
    const { tracker, last } = createTracker({ includeShadowDom: true });
    tracker.start(container);
    await tick();
    expect(last()).toMatchObject({ total: 2, settled: 2 });

    const extra = document.createElement("img");
    extra.setAttribute("src", "/shadow-late.png");
    markCached(extra, 10);
    root.appendChild(extra);
    await tick();
    await tick();

    expect(last()).toMatchObject({ status: "done", total: 3, settled: 3 });
  });
});

describe("ImagesTracker failure retention order", () => {
  it("retains the most recently settled failures under the cap", async () => {
    // DOM order: slow-settling first image, fast-settling second.
    // Settle order is therefore second, first — the cap keeps the last settled.
    const container = mount(`<img src="/first.png"><img src="/second.png">`);
    const [first, second] = Array.from(container.querySelectorAll("img")) as HTMLImageElement[];
    if (!first || !second) throw new Error("expected two images");

    const { tracker, last } = createTracker({ resolveErrorStatus: "off", failureLimit: 1 });
    tracker.start(container);

    second.dispatchEvent(new Event("error")); // settles first
    first.dispatchEvent(new Event("error")); // settles second (most recent)
    await tick();

    expect(last()?.settled).toBe(2);
    expect(last()?.failures.map((f) => f.url)).toEqual(["https://app.test/first.png"]);
  });

  it("keeps failures in settle order regardless of DOM order", async () => {
    const container = mount(`<img src="/a.png"><img src="/b.png"><img src="/c.png">`);
    const imgs = Array.from(container.querySelectorAll("img")) as HTMLImageElement[];

    const { tracker, last } = createTracker({ resolveErrorStatus: "off" });
    tracker.start(container);

    imgs[2]?.dispatchEvent(new Event("error"));
    imgs[0]?.dispatchEvent(new Event("error"));
    imgs[1]?.dispatchEvent(new Event("error"));
    await tick();

    expect(last()?.failures.map((f) => f.url)).toEqual([
      "https://app.test/c.png",
      "https://app.test/a.png",
      "https://app.test/b.png",
    ]);
  });
});
