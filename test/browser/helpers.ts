import { expect, type Page, type APIRequestContext } from "@playwright/test";

export interface CleanFailure {
  code: number;
  url: string;
  codeSource?: "timing" | "probe" | "custom";
  kind: "img" | "svg-image";
}

export interface CleanSnapshot {
  status: "idle" | "initial" | "tracking" | "done";
  total: number;
  settled: number;
  pending: number;
  deferred: number;
  failures: CleanFailure[];
  isLoaded: boolean;
}

export interface FixtureConfig {
  options?: Record<string, unknown>;
  resolver?: {
    steps?: Array<{
      code?: number;
      delayMs?: number;
      hang?: boolean;
      reject?: boolean;
    }>;
  };
  strict?: boolean;
  html?: string;
  autoAttach?: boolean;
}

export const CROSS_ORIGIN = "http://localhost:4174";

export function imageUrl(
  name: string,
  params: Record<string, string | number> = {},
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    query.set(key, String(value));
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return `/__api/img/${name}${suffix}`;
}

export function crossImageUrl(
  name: string,
  params: Record<string, string | number> = {},
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    query.set(key, String(value));
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return `${CROSS_ORIGIN}/img/${name}${suffix}`;
}

export async function openFixture(
  page: Page,
  config: FixtureConfig = {},
): Promise<void> {
  const query = encodeURIComponent(JSON.stringify(config));
  await page.goto(`/?config=${query}`);
  await page.waitForFunction(() => Boolean(window.__harness?.api));
}

export async function getSnapshot(page: Page): Promise<CleanSnapshot> {
  return page.evaluate(() => window.__harness.getSnapshot());
}

export async function getTimeline(page: Page): Promise<CleanSnapshot[]> {
  return page.evaluate(() => window.__harness.getTimeline());
}

export async function getSettledEvents(page: Page): Promise<CleanSnapshot[]> {
  return page.evaluate(() => window.__harness.getSettledEvents());
}

export async function getResolverCalls(
  page: Page,
): Promise<Array<{ index: number; url: string; aborted: boolean }>> {
  return page.evaluate(() => window.__harness.getResolverCalls());
}

export async function attach(page: Page): Promise<void> {
  await page.evaluate(() => window.__harness.attach());
}

export async function detach(page: Page): Promise<void> {
  await page.evaluate(() => window.__harness.detach());
}

export async function unmount(page: Page): Promise<void> {
  await page.evaluate(() => window.__harness.setMounted(false));
}

export async function expectSnapshot(
  page: Page,
  expected: Partial<CleanSnapshot>,
  timeout = 8_000,
): Promise<void> {
  await expect.poll(() => getSnapshot(page), { timeout }).toMatchObject(expected);
}

export async function resetStats(
  request: APIRequestContext,
): Promise<void> {
  const response = await request.post("/__api/reset-stats");
  expect(response.ok()).toBe(true);
}

export interface FixtureRequest {
  origin: "app" | "cross";
  method: string;
  path: string;
  search: string;
  range: string | null;
  status: number;
}

export async function getRequests(
  request: APIRequestContext,
): Promise<FixtureRequest[]> {
  const response = await request.get("/__api/stats");
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { requests: FixtureRequest[] };
  return body.requests;
}

export function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}
