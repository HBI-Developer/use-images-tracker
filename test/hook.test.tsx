import { StrictMode, useEffect, useState } from "react";
import type { ReactElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useImagesTracker } from "../src/use-images-tracker";

function Gallery({ urls }: { urls: string[] }) {
  const { tracker, isLoaded, failures, total, settled } = useImagesTracker();
  return (
    <div>
      <div ref={tracker} data-testid="container">
        {urls.map((url) => (
          <img key={url} src={url} alt={url} />
        ))}
      </div>
      <span data-testid="state">{isLoaded ? "loaded" : "loading"}</span>
      <span data-testid="counters">{`${total}:${settled}`}</span>
      <span data-testid="failures">{String(failures.length)}</span>
    </div>
  );
}

function DynamicGallery({ urls }: { urls: string[] }) {
  const { tracker, isLoaded, total, repeating } = useImagesTracker();

  useEffect(() => {
    repeating();
  }, [repeating, urls]);

  return (
    <div>
      <div ref={tracker}>
        {urls.map((url) => (
          <img key={url} src={url} alt={url} />
        ))}
      </div>
      <span data-testid="state">{isLoaded ? "loaded" : "loading"}</span>
      <span data-testid="total">{String(total)}</span>
    </div>
  );
}

async function renderAsync(ui: ReactElement) {
  await act(async () => {
    render(ui);
  });
}

function fireLoads() {
  return act(async () => {
    for (const img of Array.from(document.querySelectorAll("img"))) {
      img.dispatchEvent(new Event("load"));
    }
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useImagesTracker", () => {
  it("reports progress and completion", async () => {
    await renderAsync(<Gallery urls={["/a.png", "/b.png"]} />);

    expect(screen.getByTestId("state")).toHaveTextContent("loading");
    expect(screen.getByTestId("counters")).toHaveTextContent("2:0");

    await fireLoads();

    expect(screen.getByTestId("state")).toHaveTextContent("loaded");
    expect(screen.getByTestId("counters")).toHaveTextContent("2:2");
  });

  it("does not double-count under StrictMode", async () => {
    await renderAsync(
      <StrictMode>
        <Gallery urls={["/a.png", "/b.png"]} />
      </StrictMode>,
    );

    expect(screen.getByTestId("counters")).toHaveTextContent("2:0");

    await fireLoads();

    expect(screen.getByTestId("counters")).toHaveTextContent("2:2");
    expect(screen.getByTestId("state")).toHaveTextContent("loaded");
  });

  it("reports failures", async () => {
    await renderAsync(<Gallery urls={["/broken.png"]} />);

    await act(async () => {
      document.querySelector("img")?.dispatchEvent(new Event("error"));
    });

    expect(screen.getByTestId("failures")).toHaveTextContent("1");
    expect(screen.getByTestId("state")).toHaveTextContent("loaded");
  });

  it("tracks a container that mounts later", async () => {
    function Late() {
      const [show, setShow] = useState(false);
      const { tracker, isLoaded, total } = useImagesTracker();
      return (
        <div>
          <button type="button" onClick={() => setShow(true)}>
            show
          </button>
          {show && (
            <div ref={tracker}>
              <img src="/a.png" alt="a" />
            </div>
          )}
          <span data-testid="state">{isLoaded ? "loaded" : "loading"}</span>
          <span data-testid="total">{String(total)}</span>
        </div>
      );
    }

    await renderAsync(<Late />);
    expect(screen.getByTestId("state")).toHaveTextContent("loading");
    expect(screen.getByTestId("total")).toHaveTextContent("0");

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(screen.getByTestId("total")).toHaveTextContent("1");
    expect(screen.getByTestId("state")).toHaveTextContent("loading");

    await fireLoads();

    expect(screen.getByTestId("state")).toHaveTextContent("loaded");
  });

  it("re-scans when repeating runs after a URL change", async () => {
    const { rerender } = render(<DynamicGallery urls={["/a.png"]} />);

    await act(async () => {});
    expect(screen.getByTestId("total")).toHaveTextContent("1");

    await act(async () => {
      rerender(<DynamicGallery urls={["/a.png", "/b.png"]} />);
    });

    expect(screen.getByTestId("total")).toHaveTextContent("2");
    expect(screen.getByTestId("state")).toHaveTextContent("loading");

    await fireLoads();

    expect(screen.getByTestId("state")).toHaveTextContent("loaded");
  });

  it("cleans up on unmount without throwing", async () => {
    const view = render(<Gallery urls={["/a.png"]} />);

    await act(async () => {});
    const img = document.querySelector("img") as HTMLImageElement;

    view.unmount();

    expect(() => img.dispatchEvent(new Event("load"))).not.toThrow();
  });

  it("renders an idle snapshot on the server", () => {
    const html = renderToString(<Gallery urls={["/a.png"]} />);
    expect(html).toContain("loading");
    expect(html).toContain("0:0");
  });

  it("exposes pending and deferred counts", async () => {
    function PendingGallery() {
      const { tracker, pending, deferred, total } = useImagesTracker();
      return (
        <div>
          <div ref={tracker}>
            <img src="/a.png" loading="lazy" alt="" />
          </div>
          <span data-testid="counts">{`${total}:${pending}:${deferred}`}</span>
        </div>
      );
    }

    await renderAsync(<PendingGallery />);
    expect(screen.getByTestId("counts")).toHaveTextContent("1:1:1");
  });

  it("supports emptyBehavior pending with markReady", async () => {
    function EmptyGallery() {
      const { tracker, status, isLoaded, markReady } = useImagesTracker({
        emptyBehavior: "pending",
      });
      return (
        <div>
          <div ref={tracker} data-testid="empty" />
          <span data-testid="status">{status}</span>
          <span data-testid="loaded">{String(isLoaded)}</span>
          <button type="button" onClick={markReady}>
            ready
          </button>
        </div>
      );
    }

    await renderAsync(<EmptyGallery />);

    expect(screen.getByTestId("status")).toHaveTextContent("initial");
    expect(screen.getByTestId("loaded")).toHaveTextContent("false");

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(screen.getByTestId("status")).toHaveTextContent("done");
    expect(screen.getByTestId("loaded")).toHaveTextContent("true");
  });
});
