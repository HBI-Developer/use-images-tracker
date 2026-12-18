import { expect, test } from "@playwright/test";
import {
  expectSnapshot,
  getSnapshot,
  getTimeline,
  imageUrl,
  openFixture,
} from "./helpers";

test("settles a 300-image batch quickly and accurately", async ({ page }) => {
  await openFixture(page, {});
  await expectSnapshot(page, { status: "done", total: 0 });

  const result = await page.evaluate(async () => {
    const container = document.getElementById("container");
    if (!container) throw new Error("container missing");
    const start = performance.now();
    for (let i = 0; i < 300; i += 1) {
      const img = document.createElement("img");
      img.width = 4;
      img.height = 4;
      img.src =
        i % 5 === 0
          ? `/__api/img/missing.svg?case=perf-${i}`
          : `/__api/img/ok.svg?case=perf-${i}`;
      container.append(img);
    }
    await new Promise<void>((resolve) => {
      const check = () => {
        const snapshot = window.__harness.getSnapshot();
        if (snapshot.total === 300 && snapshot.status === "done") resolve();
        else setTimeout(check, 20);
      };
      check();
    });
    return {
      elapsed: performance.now() - start,
      snapshot: window.__harness.getSnapshot(),
    };
  });

  expect(result.snapshot).toMatchObject({
    status: "done",
    total: 300,
    settled: 300,
    pending: 0,
    deferred: 0,
    isLoaded: true,
  });
  expect(result.snapshot.failures).toHaveLength(60);
  // Status resolution may finish after the image itself settles.
  await expect
    .poll(
      async () =>
        (await getSnapshot(page)).failures.every(
          (failure) => failure.code === 404,
        ),
      { timeout: 5_000 },
    )
    .toBe(true);
  // Generous CI-safe ceiling: local runs settle in well under a second.
  expect(result.elapsed).toBeLessThan(8_000);
});

test("unrelated attribute mutations do not trigger reconciles", async ({
  page,
}) => {
  await openFixture(page, {
    html: [
      `<a id="link" href="/one">link</a>`,
      `<img src="${imageUrl("ok.svg", { case: "perf-filter" })}" width="20" height="20">`,
    ].join(""),
  });
  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  const before = (await getTimeline(page)).length;
  const elapsed = await page.evaluate(async () => {
    const link = document.getElementById("link");
    if (!link) throw new Error("link missing");
    const start = performance.now();
    for (let i = 0; i < 500; i += 1) {
      link.setAttribute("href", `/link-${i}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    return performance.now() - start;
  });

  expect((await getTimeline(page)).length).toBe(before);
  expect(await getSnapshot(page)).toMatchObject({ total: 1, settled: 1 });
  expect(elapsed).toBeLessThan(2_000);
});
