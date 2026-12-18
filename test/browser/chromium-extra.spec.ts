import { expect, test } from "@playwright/test";
import {
  crossImageUrl,
  expectSnapshot,
  getSnapshot,
  imageUrl,
  openFixture,
  resetStats,
} from "./helpers";

test.beforeEach(async ({ request }) => {
  await resetStats(request);
});

test("failureLimit keeps the most recent failures", async ({ page }) => {
  await openFixture(page, {
    options: { failureLimit: 2 },
    html: `<div id="extra"></div>`,
  });
  await expectSnapshot(page, { total: 0, status: "done" });

  await page.evaluate(async () => {
    const extra = document.getElementById("extra");
    if (!extra) throw new Error("extra container missing");
    for (let i = 0; i < 6; i += 1) {
      const img = document.createElement("img");
      img.width = 20;
      img.height = 20;
      img.src = `/__api/img/missing.svg?case=failure-limit-${i}`;
      await new Promise<void>((resolve) => {
        img.addEventListener("error", () => resolve(), { once: true });
        extra.append(img);
      });
    }
  });

  await expectSnapshot(page, {
    status: "done",
    total: 6,
    settled: 6,
    isLoaded: true,
  });
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(2);
  expect(snapshot.failures.map((failure) => failure.url)).toEqual([
    expect.stringContaining("failure-limit-4"),
    expect.stringContaining("failure-limit-5"),
  ]);
});

test("includeImageInFailures keeps the DOM node only when enabled", async ({
  page,
}) => {
  await openFixture(page, {
    options: { includeImageInFailures: true },
    html: `<img id="tracked" src="${imageUrl("missing.svg", { case: "include-node" })}" width="20" height="20">`,
  });
  await expectSnapshot(page, { status: "done", total: 1, settled: 1 });
  expect(
    await page.evaluate(
      () =>
        window.__harness.api?.failures[0]?.image ===
        document.getElementById("tracked"),
    ),
  ).toBe(true);

  await openFixture(page, {
    html: `<img src="${imageUrl("missing.svg", { case: "omit-node" })}" width="20" height="20">`,
  });
  await expectSnapshot(page, { status: "done", total: 1, settled: 1 });
  expect(
    await page.evaluate(() => window.__harness.api?.failures[0]?.image),
  ).toBeUndefined();
});

test("observe: false ignores dynamic DOM until repeating rescans", async ({
  page,
}) => {
  await openFixture(page, {
    options: { observe: false },
    html: `<img src="${imageUrl("ok.svg", { case: "observe-off-initial" })}" width="20" height="20">`,
  });
  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  await page.evaluate(() => {
    const img = document.createElement("img");
    img.width = 20;
    img.height = 20;
    img.src = "/__api/img/missing.svg?case=observe-off-dynamic";
    document.getElementById("container")?.append(img);
  });
  await page.waitForTimeout(300);
  expect(await getSnapshot(page)).toMatchObject({
    status: "done",
    total: 1,
    settled: 1,
  });
  expect((await getSnapshot(page)).failures).toHaveLength(0);

  await page.evaluate(() => window.__harness.api?.repeating());
  await expectSnapshot(page, {
    status: "done",
    total: 2,
    settled: 2,
    isLoaded: true,
  });
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]?.url).toContain("observe-off-dynamic");
});

test("retracking after repeating does not duplicate records", async ({
  page,
}) => {
  await openFixture(page, {
    html: `<img src="${imageUrl("ok.svg", { case: "retrack" })}" width="20" height="20">`,
  });
  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });

  await page.evaluate(() => {
    const unrelated = document.createElement("div");
    unrelated.textContent = "unrelated";
    document.getElementById("container")?.append(unrelated);
  });
  await page.waitForTimeout(100);
  expect(await getSnapshot(page)).toMatchObject({
    status: "done",
    total: 1,
    settled: 1,
  });
  expect((await getSnapshot(page)).failures).toHaveLength(0);

  await page.evaluate(() => window.__harness.api?.repeating());
  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });
  expect((await getSnapshot(page)).failures).toHaveLength(0);
});

test("cross-origin failures never resolve status without a resolver", async ({
  page,
}) => {
  await openFixture(page, {
    html: `<img src="${crossImageUrl("missing.svg", { case: "cross-status" })}" width="20" height="20">`,
  });
  await expectSnapshot(page, {
    status: "done",
    total: 1,
    settled: 1,
    isLoaded: true,
  });
  const snapshot = await getSnapshot(page);
  expect(snapshot.failures).toHaveLength(1);
  expect(snapshot.failures[0]).toMatchObject({ code: 0, kind: "img" });
  expect(snapshot.failures[0]?.codeSource).toBeUndefined();
});
