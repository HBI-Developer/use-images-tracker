import { useCallback, useEffect, useRef, useState } from "react";
import { ImagesTracker } from "./controller";
import type {
  ImagesTrackerSnapshot,
  UseImagesTrackerOptions,
  UseImagesTrackerResult,
} from "./types";

const IDLE_SNAPSHOT: ImagesTrackerSnapshot = {
  status: "idle",
  total: 0,
  settled: 0,
  pending: 0,
  deferred: 0,
  failures: [],
};

export function useImagesTracker(
  options: UseImagesTrackerOptions = {},
): UseImagesTrackerResult {
  const optionsRef = useRef(options);
  const [snapshot, setSnapshot] = useState<ImagesTrackerSnapshot>(IDLE_SNAPSHOT);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const controllerRef = useRef<ImagesTracker | null>(null);

  // Keep the latest options without recreating the controller.
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  // Stable callback ref: handles late-mounted and replaced containers.
  const tracker = useCallback((node: HTMLElement | null) => {
    setContainer((previous) => (previous === node ? previous : node));
  }, []);

  useEffect(() => {
    const controller = new ImagesTracker({
      onChange: setSnapshot,
      getOptions: () => optionsRef.current,
    });
    controllerRef.current = controller;

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (container) {
      controller.start(container);
    } else {
      controller.detach();
    }
  }, [container]);

  const repeating = useCallback(() => {
    controllerRef.current?.repeating();
  }, []);

  const markReady = useCallback(() => {
    controllerRef.current?.markReady();
  }, []);

  const addRoot = useCallback((root: ShadowRoot | Document | Element) => {
    controllerRef.current?.addRoot(root);
  }, []);

  const clearRoots = useCallback(() => {
    controllerRef.current?.clearRoots();
  }, []);

  return {
    ...snapshot,
    tracker,
    isLoaded: snapshot.status === "done",
    repeating,
    markReady,
    addRoot,
    clearRoots,
  };
}
