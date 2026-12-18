import { expect, test, type Page } from "@playwright/test";
import {
  CROSS_ORIGIN,
  attach,
  crossImageUrl,
  expectSnapshot,
  getRequests,
  getResolverCalls,
  getSettledEvents,
  getSnapshot,
  getTimeline,
  imageUrl,
  openFixture,
  resetStats,
  unmount,
  watchPageErrors,
} from "./helpers";

test.beforeEach(async ({ request }) => {
  await resetStats(request);
});

function statusSource(browserName: string): "timing" | "probe" {
  return browserName === "webkit" ? "probe" : "timing";
}

async function appendIframeImage(page: Page, src: string): Promise<void> {
  await page.evaluate(async (imageSource) => {
    const frame = document.getElementById("frame") as HTMLIFrameElement | null;
    if (!frame) throw new Error("iframe fixture missing");
    if (frame.contentDocument?.readyState !== "complete") {
      await new Promise<void>((resolve) => {
        frame.addEventListener("load", () => resolve(), { once: true });
      });
    }
    const doc = frame.contentDocument;
    if (!doc) throw new Error("iframe document unavailable");
    const img = doc.createElement("img");
    img.src = imageSource;
    img.width = 20;
    img.height = 20;
    doc.body.append(img);
  }, src);
}

test("basic load: counts, done state and onSettled", async ({ page }) => {
  await openFixture(page, {
    html: [
      `<img src="${imageUrl("ok.svg", { case: "basic-1" })}" width="20" height="20">`,
      `<img src="${imageUrl("small.svg", { case: "basic-2" })}" width="12" height="12">`,
      `<img src="${imageUrl("missing.svg", { case: "basic-3" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "done",
    total: 3,
    settled: 3,
    pending: 0,
    deferred: 0,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({
    code: 404,
    kind: "img",
    url: expect.stringContaining("missing.svg"),
  });

  const settled = await getSettledEvents(page);
  expect(settled).toHaveLength(1);
  expect(settled[0]).toMatchObject({ status: "done", total: 3 });
});

test("same-origin failures use timing or the ranged GET probe", async ({
  page,
  browserName,
  request,
}) => {
  await openFixture(page, {
    html: [
      `<img src="${imageUrl("missing.svg", { case: "status-404" })}" width="20" height="20">`,
      `<img src="${imageUrl("error-500", { case: "status-500" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "done",
    total: 2,
    settled: 2,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  const expectedSource = statusSource(browserName);
  const codes = snapshot.failures.map((failure) => failure.code).sort((a, b) => a - b);
  expect(codes).toEqual([404, 500]);
  for (const failure of snapshot.failures) {
    expect(failure.codeSource).toBe(expectedSource);
  }

  const requests = await getRequests(request);
  for (const name of ["missing.svg", "error-500"]) {
    const probes = requests.filter(
      (entry) =>
        entry.origin === "app" &&
        entry.path.endsWith(`/${name}`) &&
        entry.range !== null,
    );
    if (browserName === "webkit") {
      expect(probes.length).toBeGreaterThanOrEqual(1);
      expect(probes.every((entry) => entry.range === "bytes=0-0")).toBe(true);
    } else {
      expect(probes).toHaveLength(0);
    }
  }
});

test("redirect and non-image HTTP failures stay honest", async ({
  page,
  browserName,
  request,
}) => {
  await openFixture(page, {
    html: [
      `<img src="${imageUrl("redirect-missing", { case: "redirect-same" })}" width="20" height="20">`,
      `<img src="${imageUrl("redirect-cross", { case: "redirect-cross" })}" width="20" height="20">`,
      `<img src="${imageUrl("corrupt-range.png", { case: "corrupt-range" })}" width="20" height="20">`,
      `<img src="${imageUrl("corrupt-large.png", { case: "corrupt-large" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "done",
    total: 4,
    settled: 4,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(4);
  const byName = (name: string) => {
    const failure = snapshot.failures.find((entry) => entry.url.includes(name));
    expect(failure, `failure for ${name}`).toBeTruthy();
    return failure as NonNullable<typeof failure>;
  };

  expect(byName("redirect-missing").code).toBe(404);
  expect(byName("redirect-cross").code).toBe(0);
  expect(byName("redirect-cross").codeSource).toBeUndefined();
  expect(byName("corrupt-range.png").code).toBe(200);
  expect(byName("corrupt-range.png").codeSource).toBe(statusSource(browserName));
  expect(byName("corrupt-large.png").code).toBe(200);
  expect(byName("corrupt-large.png").codeSource).toBe(statusSource(browserName));

  if (browserName === "webkit") {
    const requests = await getRequests(request);
    const probeFor = (name: string) =>
      requests.find(
        (entry) =>
          entry.origin === "app" &&
          entry.path.endsWith(`/${name}`) &&
          entry.range === "bytes=0-0",
      );
    expect(probeFor("corrupt-range.png")?.status).toBe(206);
    expect(probeFor("corrupt-large.png")?.status).toBe(200);
  }
});

test("custom resolver provides a validated status", async ({ page }) => {
  await openFixture(page, {
    options: { resolveErrorStatus: "custom", resolveStatusTimeout: 1_000 },
    resolver: { steps: [{ code: 404 }] },
    html: `<img src="${crossImageUrl("missing.svg", { case: "resolver-fast" })}" width="20" height="20">`,
  });

  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({
    code: 404,
    codeSource: "custom",
    kind: "img",
  });

  const calls = await getResolverCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toContain("/img/missing.svg");
  expect(calls[0]?.aborted).toBe(false);
});

test("resolver timeout aborts the signal, frees the slot and ignores late values", async ({
  page,
}) => {
  await openFixture(page, {
    options: {
      resolveErrorStatus: "custom",
      maxConcurrentProbes: 1,
      resolveStatusTimeout: 150,
    },
    resolver: { steps: [{ delayMs: 400, code: 404 }] },
    html: [
      `<img src="${crossImageUrl("missing.svg", { case: "resolver-timeout-1" })}" width="20" height="20">`,
      `<img src="${crossImageUrl("missing.svg", { case: "resolver-timeout-2" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "done",
    total: 2,
    settled: 2,
    isLoaded: true,
  });
  await expect
    .poll(async () => (await getResolverCalls(page)).length, { timeout: 3_000 })
    .toBe(2);

  const calls = await getResolverCalls(page);
  expect(calls[0]?.aborted).toBe(true);

  // The first resolver resolves late; its value must not be applied.
  await page.waitForTimeout(500);
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(2);
  expect(snapshot.failures.every((failure) => failure.code === 0)).toBe(true);
  expect(snapshot.failures.every((failure) => !failure.codeSource)).toBe(true);
});

test("cached images: decode distinguishes valid content from failures", async ({
  page,
}) => {
  await openFixture(page, {
    autoAttach: false,
    html: [
      `<img id="cached-ok" src="${imageUrl("viewbox.svg", { case: "cached-ok" })}" style="width:20px;height:20px">`,
      `<img id="cached-bad" src="${imageUrl("missing.svg", { case: "cached-bad" })}" style="width:20px;height:20px">`,
    ].join(""),
  });

  await page.waitForFunction(() => {
    const ok = document.getElementById("cached-ok") as HTMLImageElement | null;
    const bad = document.getElementById("cached-bad") as HTMLImageElement | null;
    return Boolean(ok?.complete && bad?.complete);
  });

  // Force the ambiguous `complete && naturalWidth === 0` branch for the
  // valid image so the real `decode()` path is exercised in every engine.
  await page.evaluate(() => {
    const img = document.getElementById("cached-ok");
    if (!img) throw new Error("cached image missing");
    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      get: () => 0,
    });
  });

  await attach(page);
  await expectSnapshot(page, {
    status: "done",
    total: 2,
    settled: 2,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({
    code: 404,
    url: expect.stringContaining("missing.svg"),
  });
});

test("204 No Content is reported as a failure with its real status", async ({
  page,
  browserName,
}) => {
  await openFixture(page, {
    html: `<img src="${imageUrl("no-content", { case: "no-content" })}" width="20" height="20">`,
  });

  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({
    code: 204,
    codeSource: statusSource(browserName),
    kind: "img",
  });
});

test("lazy offscreen image stays pending and deferred by default", async ({
  page,
}) => {
  await openFixture(page, {
    html: [
      `<div style="height:12000px"></div>`,
      `<img id="lazy" loading="lazy" src="${imageUrl("ok.svg", { case: "lazy-default" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "tracking",
    total: 1,
    settled: 0,
    pending: 1,
    deferred: 1,
    isLoaded: false,
  });

  await page.waitForTimeout(300);
  const snapshot = await getSnapshot(page);
  expect(snapshot).toMatchObject({ pending: 1, deferred: 1, settled: 0 });
});

test("forceLoad eager loads a lazy image and restores the attribute", async ({
  page,
}) => {
  await openFixture(page, {
    options: { forceLoad: "eager" },
    html: [
      `<div style="height:12000px"></div>`,
      `<img id="lazy" loading="lazy" src="${imageUrl("ok.svg", { case: "lazy-eager" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  const state = await page.evaluate(() => {
    const img = document.getElementById("lazy") as HTMLImageElement | null;
    return {
      loading: img?.getAttribute("loading"),
      complete: img?.complete,
      naturalWidth: img?.naturalWidth,
    };
  });
  expect(state).toEqual({ loading: "lazy", complete: true, naturalWidth: 20 });
});

test("forceLoad preload warms the URL without touching the element", async ({
  page,
  request,
}) => {
  await openFixture(page, {
    options: { forceLoad: "preload" },
    html: [
      `<div style="height:12000px"></div>`,
      `<img id="lazy" loading="lazy" src="${imageUrl("ok.svg", { case: "lazy-preload" })}" width="20" height="20">`,
    ].join(""),
  });

  await expect
    .poll(
      async () =>
        (await getRequests(request)).some(
          (entry) =>
            entry.origin === "app" &&
            entry.path.endsWith("/ok.svg") &&
            entry.search.includes("lazy-preload"),
        ),
      { timeout: 5_000 },
    )
    .toBe(true);

  expect(
    await page.evaluate(() =>
      document.getElementById("lazy")?.getAttribute("loading"),
    ),
  ).toBe("lazy");
});

test("shadowDom all discovers a closed root attached after start", async ({
  page,
}) => {
  await openFixture(page, { options: { shadowDom: "all" } });
  await expectSnapshot(page, { total: 0, status: "done" });

  const shadowImage = imageUrl("ok.svg", { case: "shadow-all" });
  const closed = await page.evaluate((src) => {
    const container = document.getElementById("container");
    if (!container) throw new Error("container missing");
    const host = document.createElement("div");
    container.append(host);
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<img src="${src}" width="20" height="20">`;
    window.__shadowHost = host;
    return host.shadowRoot === null;
  }, shadowImage);
  expect(closed).toBe(true);

  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });
});

test("addRoot tracks a closed root created before attachment and prunes it", async ({
  page,
}) => {
  await openFixture(page, {
    autoAttach: false,
    html: `<div id="host"></div>`,
  });

  const addedImage = imageUrl("ok.svg", { case: "add-root" });
  await page.evaluate((src) => {
    const host = document.getElementById("host");
    if (!host) throw new Error("host missing");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<img src="${src}" width="20" height="20">`;
    window.__addedRoot = root;
    window.__addedHost = host;
  }, addedImage);

  await attach(page);
  await page.waitForFunction(
    () => window.__harness.getSnapshot().status !== "idle",
  );
  await page.evaluate(() => {
    if (!window.__addedRoot) throw new Error("added root missing");
    window.__harness.api?.addRoot(window.__addedRoot);
  });

  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  await page.evaluate(() => window.__addedHost?.remove());
  await expectSnapshot(page, { status: "done", total: 0, isLoaded: true });
});

test("same-origin iframe images are tracked only with iframes enabled", async ({
  page,
}) => {
  const iframeHtml = `<iframe id="frame" src="/iframe.html" width="300" height="100"></iframe>`;

  await openFixture(page, { options: { iframes: true }, html: iframeHtml });
  await appendIframeImage(page, imageUrl("ok.svg", { case: "iframe-on" }));
  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  await openFixture(page, { html: iframeHtml });
  await appendIframeImage(page, imageUrl("ok.svg", { case: "iframe-off" }));
  await page.waitForTimeout(300);
  expect(await getSnapshot(page)).toMatchObject({
    status: "done",
    total: 0,
    isLoaded: true,
  });
});

test("cross-origin iframe content is skipped silently", async ({
  page,
  request,
}) => {
  const errors = watchPageErrors(page);
  await openFixture(page, {
    options: { iframes: true },
    html: `<iframe id="frame" src="${CROSS_ORIGIN}/iframe.html" width="300" height="100"></iframe>`,
  });

  await expect
    .poll(
      async () =>
        (await getRequests(request)).some(
          (entry) => entry.origin === "cross" && entry.path === "/img/ok.svg",
        ),
      { timeout: 5_000 },
    )
    .toBe(true);

  await page.waitForTimeout(150);
  expect(await getSnapshot(page)).toMatchObject({
    status: "done",
    total: 0,
    isLoaded: true,
  });
  expect(errors).toEqual([]);
});

test("changing src re-tracks the image", async ({ page }) => {
  await openFixture(page, {
    html: `<img id="img" src="${imageUrl("ok.svg", { case: "src-before" })}" width="20" height="20">`,
  });
  await expectSnapshot(page, { status: "done", total: 1, settled: 1 });

  await page.evaluate(
    (next) => {
      const img = document.getElementById("img") as HTMLImageElement | null;
      if (!img) throw new Error("image missing");
      img.src = next;
    },
    imageUrl("missing.svg", { case: "src-after" }),
  );

  await expect
    .poll(async () => (await getSnapshot(page)).failures.map((f) => f.url))
    .toEqual([expect.stringContaining("src-after")]);
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({
    code: 404,
    url: expect.stringContaining("src-after"),
  });
});

test("sizes mutation follows the browser's responsive re-selection", async ({
  page,
  browserName,
}) => {
  await openFixture(page, {
    html: `<img id="img" src="${imageUrl("ok.svg", { case: "sizes-fallback" })}" srcset="${imageUrl("missing.svg", { case: "sizes-small" })} 100w, ${imageUrl("ok.svg", { case: "sizes-large" })} 1000w" sizes="100vw" width="200" height="20">`,
  });
  await expectSnapshot(page, { status: "done", total: 1, settled: 1 });
  expect((await getSnapshot(page)).failures).toHaveLength(0);

  await page.evaluate(() => {
    const img = document.getElementById("img") as HTMLImageElement | null;
    if (!img) throw new Error("image missing");
    img.sizes = "100px";
  });

  if (browserName === "chromium") {
    // Chromium 160 does not re-run responsive source selection when only
    // `sizes` changes. The hook re-tracks on the mutation but must not
    // fabricate a failure; currentSrc stays on the large candidate.
    await page.waitForTimeout(300);
    const state = await page.evaluate(() => {
      const img = document.getElementById("img") as HTMLImageElement | null;
      return { currentSrc: img?.currentSrc ?? "", snapshot: window.__harness.getSnapshot() };
    });
    expect(state.currentSrc).toContain("sizes-large");
    expect(state.snapshot).toMatchObject({
      status: "done",
      total: 1,
      settled: 1,
      isLoaded: true,
    });
    expect(state.snapshot.failures).toHaveLength(0);
  } else {
    await expect
      .poll(async () => (await getSnapshot(page)).failures.map((f) => f.url))
      .toEqual([expect.stringContaining("sizes-small")]);
    const snapshot = await getSnapshot(page);
    expect(snapshot.failures).toHaveLength(1);
    expect(snapshot.failures[0]?.url).toContain("sizes-small");
  }
});

test("viewport resize re-selects a picture source", async ({ page }) => {
  await openFixture(page, {
    html: `<picture><source media="(min-width: 800px)" srcset="${imageUrl("ok.svg", { case: "resize-large" })}"><img id="img" src="${imageUrl("missing.svg", { case: "resize-small" })}" width="20" height="20"></picture>`,
  });
  await expectSnapshot(page, { status: "done", total: 1, settled: 1 });
  expect((await getSnapshot(page)).failures).toHaveLength(0);

  await page.setViewportSize({ width: 500, height: 720 });

  await expect
    .poll(async () => (await getSnapshot(page)).failures.map((f) => f.url))
    .toEqual([expect.stringContaining("resize-small")]);
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]?.url).toContain("resize-small");
});

test("StrictMode does not double-count and unmount aborts work and restores patches", async ({
  page,
}) => {
  const errors = watchPageErrors(page);
  await openFixture(page, {
    strict: true,
    options: { shadowDom: "all", resolveErrorStatus: "custom" },
    resolver: { steps: [{ hang: true }] },
    html: [
      `<img src="${imageUrl("ok.svg", { case: "strict-ok" })}" width="20" height="20">`,
      `<img src="${crossImageUrl("missing.svg", { case: "strict-fail" })}" width="20" height="20">`,
    ].join(""),
  });

  await expectSnapshot(page, {
    status: "done",
    total: 2,
    settled: 2,
    isLoaded: true,
  });
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({ code: 0, kind: "img" });
  await expect
    .poll(async () => (await getResolverCalls(page)).length, { timeout: 3_000 })
    .toBe(1);

  const timeline = await getTimeline(page);
  expect(timeline.every((entry) => entry.total <= 2)).toBe(true);
  expect(
    await page.evaluate(
      () => Element.prototype.attachShadow !== window.__originalAttachShadow,
    ),
  ).toBe(true);

  await page.evaluate(() => {
    window.__container = document.getElementById("container") ?? undefined;
  });
  await unmount(page);

  await expect
    .poll(async () => (await getResolverCalls(page))[0]?.aborted ?? false)
    .toBe(true);
  expect(
    await page.evaluate(
      () => Element.prototype.attachShadow === window.__originalAttachShadow,
    ),
  ).toBe(true);

  const timelineBefore = (await getTimeline(page)).length;
  const settledBefore = (await getSettledEvents(page)).length;
  await page.evaluate(() => {
    const img = document.createElement("img");
    img.src = "/__api/img/missing.svg?after-unmount=1";
    (window.__container ?? document.body).append(img);
  });
  await page.waitForTimeout(300);
  expect(await getTimeline(page)).toHaveLength(timelineBefore);
  expect(await getSettledEvents(page)).toHaveLength(settledBefore);
  expect(errors).toEqual([]);
});

test("repeating invalidates an in-flight resolver result", async ({ page }) => {
  await openFixture(page, {
    options: { resolveErrorStatus: "custom" },
    resolver: {
      steps: [{ delayMs: 300, code: 404 }, { hang: true }],
    },
    html: `<img src="${crossImageUrl("missing.svg", { case: "repeating" })}" width="20" height="20">`,
  });

  await expectSnapshot(page, { status: "done", total: 1, settled: 1 });
  await expect
    .poll(async () => (await getResolverCalls(page)).length, { timeout: 3_000 })
    .toBe(1);

  await page.evaluate(() => window.__harness.api?.repeating());
  await expect
    .poll(async () => (await getResolverCalls(page)).length, { timeout: 3_000 })
    .toBe(2);

  const calls = await getResolverCalls(page);
  expect(calls[0]?.aborted).toBe(true);

  await page.waitForTimeout(450);
  const snapshot = await getSnapshot(page);
  expect(snapshot).toMatchObject({ status: "done", total: 1, settled: 1 });
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]?.code).toBe(0);
  expect(snapshot.failures[0]?.codeSource).toBeUndefined();
});

test("SVG <image> elements are tracked as svg-image", async ({ page }) => {
  await openFixture(page, { options: { svgImages: true } });
  await expectSnapshot(page, { total: 0, status: "done" });

  await page.evaluate(() => {
    const container = document.getElementById("container");
    if (!container) throw new Error("container missing");
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.id = "svg-tracked";
    svg.setAttribute("width", "40");
    svg.setAttribute("height", "20");
    const slow = document.createElementNS(NS, "image");
    slow.setAttribute("href", "/__api/img/slow.svg?delay=1500&case=svg-slow");
    slow.setAttribute("width", "20");
    slow.setAttribute("height", "20");
    svg.append(slow);
    container.append(svg);
  });

  await expectSnapshot(page, {
    status: "tracking",
    total: 1,
    pending: 1,
    deferred: 1,
    settled: 0,
    isLoaded: false,
  });

  await page.evaluate(() => {
    const svg = document.getElementById("svg-tracked");
    if (!svg) throw new Error("svg missing");
    const NS = "http://www.w3.org/2000/svg";
    const bad = document.createElementNS(NS, "image");
    bad.setAttribute("href", "/__api/img/missing.svg?case=svg-bad");
    bad.setAttribute("width", "20");
    bad.setAttribute("height", "20");
    svg.append(bad);
  });

  await expectSnapshot(page, {
    status: "done",
    total: 2,
    settled: 2,
    isLoaded: true,
  });

  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({
    code: 404,
    kind: "svg-image",
    url: expect.stringContaining("svg-bad"),
  });
});

test("empty container: loaded by default, pending with emptyBehavior, markReady resolves", async ({
  page,
}) => {
  await openFixture(page, {});
  await expectSnapshot(page, {
    status: "done",
    total: 0,
    isLoaded: true,
  });

  await openFixture(page, { options: { emptyBehavior: "pending" } });
  await page.waitForTimeout(100);
  expect(await getSnapshot(page)).toMatchObject({
    status: "initial",
    total: 0,
    isLoaded: false,
  });

  await page.evaluate(() => window.__harness.api?.markReady());
  await expectSnapshot(page, {
    status: "done",
    total: 0,
    isLoaded: true,
  });
});
