import { MarkdownRenderChild, MarkdownRenderer, type App } from "obsidian";

import type {
  AdjustableMediaApi,
  StaticExportHandle,
  StaticExportRequest,
} from "../export/contract.ts";
import { planStaticExport } from "../export/sourcePlan.ts";
import { effectiveWrapSkips } from "../layout/floatOrder.ts";
import { modelFromBlock } from "../layout/model.ts";
import { numberMarkdown } from "../markdown/crossref.ts";
import { listIndicesBesideFloats } from "../markdown/print.ts";
import { applyCalloutImageWidths } from "./calloutImages.ts";
import { markCaptions, numbered, refContextOf } from "./crossrefView.ts";
import { applySizing, renderLayout } from "./layoutView.ts";
import { blockWarning } from "./messages.ts";
import {
  applyPrintKeepWithNext,
  finalizePrintPagination,
  type PrintPaginationReport,
  type RenderedPrintEntry,
} from "./printPagination.ts";
import { wrapPrintLists } from "./readingLists.ts";

export type { PrintPaginationReport };

const DEFAULT_TIMEOUT_MS = 15_000;
const WEB_FRAME_LOAD_TIMEOUT_MS = 6_000;
const WEB_FRAME_SETTLE_MS = 600;
const staticRoots = new WeakSet<HTMLElement>();

export interface ManagedExportApi {
  readonly api: AdjustableMediaApi;
  dispose(): void;
}

/** Internal options used by print-host and print-preview adapters (never part of public `ExportApiV1`). */
export interface PrintStaticExportOptions {
  readonly allowDetachedContainer?: boolean;
  readonly onPagination?: (report: PrintPaginationReport) => void;
}

/** Whether `el` is inside a static export root (prevents print postprocessor re-entrancy). */
export function isInsideStaticExport(el: HTMLElement): boolean {
  for (let current: HTMLElement | null = el; current; current = current.parentElement) {
    if (staticRoots.has(current) || current.hasClass("vml-static-content")) {
      return true;
    }
  }
  return false;
}

/**
 * Renders a static export snapshot (`continuous` or `paged`) into one owned `.vml-static-content`
 * root appended to `request.container` without mutating caller siblings.
 */
export function renderStaticExport(app: App, request: StaticExportRequest): StaticExportHandle {
  return createStaticExportHandle(app, request);
}

/** Internal print-host adapter entry point allowing detached or unmeasured `.print` containers. */
export function renderPrintStaticExport(
  app: App,
  request: StaticExportRequest,
  options?: PrintStaticExportOptions,
): StaticExportHandle {
  return createStaticExportHandle(app, request, undefined, options);
}

/** Internal print-preview entry point reporting structured per-block pagination downgrades. */
export function renderPrintPreviewStaticExport(
  app: App,
  request: StaticExportRequest,
  onPagination?: (report: PrintPaginationReport) => void,
): StaticExportHandle {
  return createStaticExportHandle(app, request, undefined, { onPagination });
}

/**
 * Creates the cooperative `AdjustableMediaApi` exposed on the plugin instance and tracks all
 * active export handles so plugin `onunload()` cleanly disposes every mounted root.
 */
export function createExportApi(app: App): ManagedExportApi {
  const activeHandles = new Set<StaticExportHandle>();
  let apiDisposed = false;

  const api: AdjustableMediaApi = {
    exportV1: {
      version: 1,
      render(request: StaticExportRequest): StaticExportHandle {
        if (apiDisposed) {
          return rejectedHandle(createAbortError("Adjustable Media export API has been disposed"));
        }
        let handle!: StaticExportHandle;
        handle = createStaticExportHandle(app, request, () => {
          activeHandles.delete(handle);
        });
        // Handles rejected upfront have nothing mounted and already triggered cleanup.
        if (!releasedHandles.has(handle)) {
          activeHandles.add(handle);
        }
        return handle;
      },
    },
  };

  return {
    api,
    dispose(): void {
      if (apiDisposed) {
        return;
      }
      apiDisposed = true;
      const handles = [...activeHandles];
      activeHandles.clear();
      for (const handle of handles) {
        handle.dispose();
      }
    },
  };
}

const releasedHandles = new WeakSet<StaticExportHandle>();

function createAbortError(message = "Static export aborted"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function rejectedHandle(error: Error): StaticExportHandle {
  const handle: StaticExportHandle = {
    ready: Promise.reject(error),
    dispose(): void {
      // No-op: nothing was mounted.
    },
  };
  releasedHandles.add(handle);
  return handle;
}

function validateRequest(
  request: StaticExportRequest | null | undefined,
  options?: PrintStaticExportOptions,
): Error | null {
  if (!request || typeof request !== "object") {
    return new TypeError("Static export request is required");
  }
  if (typeof request.source !== "string") {
    return new TypeError("Static export source must be a string");
  }
  if (typeof request.sourcePath !== "string") {
    return new TypeError("Static export sourcePath must be a string");
  }
  if (request.mode !== "continuous" && request.mode !== "paged") {
    return new TypeError(`Unsupported static export mode: ${String(request.mode)}`);
  }
  const container = request.container;
  if (!container || typeof container.createDiv !== "function") {
    return new TypeError("Static export requires a mounted container element");
  }
  if (!options?.allowDetachedContainer) {
    if (container.isConnected === false) {
      return new Error("Static export container must be connected to a document");
    }
    const rectWidth = typeof container.getBoundingClientRect === "function"
      ? container.getBoundingClientRect().width
      : 0;
    if (!(rectWidth > 0)) {
      return new Error("Static export container must have non-zero width");
    }
  }
  if (request.signal?.aborted) {
    return createAbortError("Static export aborted");
  }
  return null;
}

function createStaticExportHandle(
  app: App,
  request: StaticExportRequest,
  onRelease?: () => void,
  options?: PrintStaticExportOptions,
): StaticExportHandle {
  const validationError = validateRequest(request, options);
  if (validationError) {
    return rejectedHandle(validationError);
  }

  const timeoutMs = typeof request.timeoutMs === "number" && Number.isFinite(request.timeoutMs)
    ? Math.max(0, request.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const modeClasses = request.mode === "paged"
    ? "vml-static-content vml-static-paged vml-print-content"
    : "vml-static-content vml-static-continuous";

  const content = request.container.createDiv({ cls: modeClasses });
  staticRoots.add(content);
  const child = new MarkdownRenderChild(content);
  if (typeof child.load === "function") {
    child.load();
  }

  const internalAbort = typeof AbortController === "function" ? new AbortController() : null;
  let disposed = false;
  let settled = false;
  let abortReason: Error | null = null;
  let unwrapLists: (() => void) | null = null;
  const abortListeners = new Set<() => void>();

  let resolveReady!: () => void;
  let rejectReady!: (reason?: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const detachSignal = (): void => {
    request.signal?.removeEventListener("abort", onExternalAbort);
  };

  let handle!: StaticExportHandle;

  const cleanupResources = (): void => {
    detachSignal();
    const pendingAborts = [...abortListeners];
    abortListeners.clear();
    for (const listener of pendingAborts) {
      listener();
    }
    internalAbort?.abort();
    if (unwrapLists) {
      const releaseLists = unwrapLists;
      unwrapLists = null;
      releaseLists();
    }
    child.unload();
    content.remove();
    staticRoots.delete(content);
    releasedHandles.add(handle);
    onRelease?.();
  };

  const disposeWithReason = (reason: Error): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    abortReason = reason;
    cleanupResources();
    if (!settled) {
      settled = true;
      rejectReady(reason);
    }
  };

  handle = {
    ready,
    dispose(): void {
      disposeWithReason(createAbortError("Static export disposed"));
    },
  };

  function onExternalAbort(): void {
    disposeWithReason(createAbortError("Static export aborted"));
  }

  request.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const onAbort = (cb: () => void): (() => void) => {
    if (disposed || request.signal?.aborted) {
      cb();
      return () => {};
    }
    abortListeners.add(cb);
    return () => {
      abortListeners.delete(cb);
    };
  };

  const isAborted = (): boolean => disposed || Boolean(request.signal?.aborted);
  const ensureActive = (): void => {
    if (isAborted()) {
      throw abortReason ?? createAbortError("Static export aborted");
    }
  };

  const run = async (): Promise<void> => {
    let clearDeadline = (): void => {};
    try {
      ensureActive();
      const token = crypto.randomUUID();
      const plan = planStaticExport(request.source, token, {
        range: request.range,
        anchors: request.anchors,
      });

      if (plan.isEmpty) {
        ensureActive();
        if (request.mode === "paged") {
          options?.onPagination?.({
            totalLayouts: 0,
            unfloated: [],
            stacked: [],
            breakable: [],
            kept: [],
          });
        }
        detachSignal();
        settled = true;
        resolveReady();
        return;
      }

      const refs = refContextOf(request.refSource ?? request.source);
      const bodyMarkdown = refs && plan.leadingContext !== "text"
        ? numberMarkdown(plan.markdown, refs.index, refs.language, plan.leadingContext)
        : numbered(plan.markdown, refs);

      const deadline = createUnifiedDeadline(content.win, timeoutMs);
      clearDeadline = () => deadline.clear();
      const stopDeadlineOnAbort = onAbort(() => deadline.clear());
      const renderWebEmbeds = Boolean(request.renderWebEmbeds);
      const waitForVideoFrames = Boolean(request.waitForVideoFrames);
      const webFrames = renderWebEmbeds && waitForVideoFrames
        ? createWebFrameTracker(content)
        : null;
      const entries: RenderedPrintEntry[] = [];

      try {
        // Start the unified wall-clock deadline before Markdown rendering so `timeoutMs` covers
        // the entire Markdown, diagram, media, and font wait budget.
        deadline.start();
        await renderBeforeDeadline(
          () => MarkdownRenderer.render(app, bodyMarkdown, content, request.sourcePath, child),
          deadline,
          onAbort,
        );
        ensureActive();
        markCaptions(content, plan.markdown, plan.leadingContext);
        if (renderWebEmbeds) {
          promoteLazyWebFrames(content);
          webFrames?.scan();
        }

        const tasks: Promise<void>[] = [];
        const skips = effectiveWrapSkips(plan.fullLines, plan.blocks);
        plan.blocks.forEach((block, index) => {
          const slot = content.querySelector<HTMLElement>(`[data-vml-print="${token}-${index}"]`);
          if (!slot) {
            return;
          }
          for (const id of plan.slotAnchors[index] ?? []) {
            slot.createSpan({ cls: "blockid", attr: { id: `^${id}` } });
          }
          const model = modelFromBlock(block);
          const root = renderLayout(slot, {
            app,
            sourcePath: request.sourcePath,
            model,
            effectiveSkip: skips[index] ?? null,
            editable: false,
            warning: blockWarning(block),
            component: child,
            refs,
            renderTasks: tasks,
            staticExport: true,
            renderWebEmbeds,
            waitForVideoFrames: request.waitForVideoFrames,
            signal: internalAbort?.signal,
          });
          entries.push({ blockIndex: index, slot, root, model, unfloated: false });
        });
        webFrames?.scan();

        if (tasks.length > 0) {
          const allTasks = Promise.allSettled(tasks).then((outcomes) => {
            for (const outcome of outcomes) {
              if (outcome.status === "rejected") {
                console.error("Adjustable Media: static export layout task failed", outcome.reason);
              }
            }
          });
          await waitWithDeadline(allTasks, deadline, onAbort, isAborted);
          if (deadline.isExpired()) {
            internalAbort?.abort();
          }
        }
        ensureActive();
        if (renderWebEmbeds) {
          promoteLazyWebFrames(content);
          webFrames?.scan();
        }

        await waitForStaticResources(
          content,
          waitForVideoFrames,
          deadline,
          onAbort,
          isAborted,
        );
        if (webFrames) {
          await webFrames.wait(deadline, onAbort, isAborted);
        }
        ensureActive();
      } finally {
        webFrames?.dispose();
        stopDeadlineOnAbort();
        deadline.clear();
      }

      for (const entry of entries) {
        applySizing(entry.root, entry.model);
      }

      if (plan.callouts.length > 0) {
        applyCalloutImageWidths(app, content, request.sourcePath, plan.callouts);
      }

      let paginationReport: PrintPaginationReport | null = null;
      if (request.mode === "paged") {
        paginationReport = finalizePrintPagination(content, entries, plan.fullLines, plan.blocks);
      }

      unwrapLists = wrapAdjacentPrintLists(content);

      if (request.mode === "paged") {
        applyPrintKeepWithNext(content);
      }

      ensureActive();
      if (paginationReport) {
        options?.onPagination?.(paginationReport);
      }
      detachSignal();
      settled = true;
      resolveReady();
    } catch (error) {
      clearDeadline();
      if (!disposed) {
        disposed = true;
        cleanupResources();
      }
      if (!settled) {
        settled = true;
        rejectReady(error);
      }
    }
  };

  void run();
  return handle;
}

interface UnifiedDeadline {
  start(): void;
  isExpired(): boolean;
  onExpire(cb: () => void): () => void;
  clear(): void;
}

function createUnifiedDeadline(win: Window, timeoutMs: number): UnifiedDeadline {
  let expired = timeoutMs <= 0;
  let timer = 0;
  let started = false;
  const listeners = new Set<() => void>();

  const fire = (): void => {
    if (expired) {
      return;
    }
    expired = true;
    timer = 0;
    const current = [...listeners];
    listeners.clear();
    for (const cb of current) {
      cb();
    }
  };

  const ensureStarted = (): void => {
    if (started || expired) {
      return;
    }
    started = true;
    timer = win.setTimeout(fire, timeoutMs);
  };

  return {
    start: ensureStarted,
    isExpired: () => expired,
    onExpire(cb: () => void): () => void {
      if (expired) {
        cb();
        return () => {};
      }
      ensureStarted();
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    clear(): void {
      if (timer) {
        win.clearTimeout(timer);
        timer = 0;
      }
      listeners.clear();
    },
  };
}

async function renderBeforeDeadline(
  render: () => Promise<void>,
  deadline: UnifiedDeadline,
  onAbort: (cb: () => void) => () => void,
): Promise<void> {
  let stopDeadline = (): void => {};
  let stopAbort = (): void => {};
  try {
    const interrupted = new Promise<never>((_resolve, reject) => {
      stopDeadline = deadline.onExpire(() => {
        const error = new Error("Static export timed out while rendering Markdown");
        error.name = "TimeoutError";
        reject(error);
      });
      stopAbort = onAbort(() => reject(createAbortError()));
    });
    await Promise.race([interrupted, render()]);
  } finally {
    stopDeadline();
    stopAbort();
  }
}

function waitWithDeadline(
  promise: Promise<void>,
  deadline: UnifiedDeadline,
  onAbort: (cb: () => void) => () => void,
  isAborted: () => boolean,
): Promise<void> {
  if (isAborted()) {
    return Promise.reject(createAbortError("Static export aborted"));
  }
  if (deadline.isExpired()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let finished = false;
    let stopDeadline = (): void => {};
    let stopAbort = (): void => {};

    const done = (aborted: boolean): void => {
      if (finished) {
        return;
      }
      finished = true;
      stopDeadline();
      stopAbort();
      if (aborted) {
        reject(createAbortError("Static export aborted"));
      } else {
        resolve();
      }
    };

    stopDeadline = deadline.onExpire(() => done(false));
    stopAbort = onAbort(() => done(true));
    void promise.then(() => done(false), () => done(false));
  });
}

async function waitForStaticResources(
  content: HTMLElement,
  waitForVideoFrames: boolean,
  deadline: UnifiedDeadline,
  onAbort: (cb: () => void) => () => void,
  isAborted: () => boolean,
): Promise<void> {
  if (isAborted()) {
    throw createAbortError("Static export aborted");
  }
  if (deadline.isExpired()) {
    return;
  }

  const waits: Promise<void>[] = [];

  for (const img of Array.from(content.querySelectorAll<HTMLImageElement>("img"))) {
    const needsDecode = (): boolean => img.naturalWidth > 0 && typeof img.decode === "function";
    if (img.complete && !needsDecode()) {
      continue;
    }
    waits.push(new Promise<void>((resolve, reject) => {
      let finished = false;
      let stopDeadline = (): void => {};
      let stopAbort = (): void => {};

      const cleanup = (): void => {
        stopDeadline();
        stopAbort();
        img.removeEventListener("load", onLoadOrError);
        img.removeEventListener("error", onLoadOrError);
      };

      const finish = (aborted: boolean): void => {
        if (finished) {
          return;
        }
        finished = true;
        cleanup();
        if (aborted) {
          reject(createAbortError("Static export aborted"));
        } else {
          resolve();
        }
      };

      const decodeThenDone = (): void => {
        if (finished) {
          return;
        }
        if (needsDecode()) {
          try {
            void img.decode().catch(() => {}).finally(() => finish(false));
          } catch {
            finish(false);
          }
        } else {
          finish(false);
        }
      };

      function onLoadOrError(): void {
        img.removeEventListener("load", onLoadOrError);
        img.removeEventListener("error", onLoadOrError);
        decodeThenDone();
      }

      stopDeadline = deadline.onExpire(() => finish(false));
      stopAbort = onAbort(() => finish(true));
      if (finished) {
        return;
      }
      if (img.complete) {
        decodeThenDone();
        return;
      }
      img.addEventListener("load", onLoadOrError);
      img.addEventListener("error", onLoadOrError);
    }));
  }

  for (const video of Array.from(content.querySelectorAll<HTMLVideoElement>("video"))) {
    const hasSource = Boolean(
      video.currentSrc
      || video.getAttribute("src")
      || video.querySelector("source"),
    );
    const isVideoReady = (): boolean => (
      waitForVideoFrames
        ? video.readyState >= 2 && !video.seeking
        : video.readyState >= 1
    );
    if (!hasSource || isVideoReady() || video.error != null) {
      continue;
    }
    if (waitForVideoFrames && video.preload !== "auto") {
      video.preload = "auto";
    }
    waits.push(new Promise<void>((resolve, reject) => {
      let finished = false;
      let stopDeadline = (): void => {};
      let stopAbort = (): void => {};

      const readyEvents = waitForVideoFrames ? ["loadeddata", "canplay", "seeked"] : ["loadedmetadata"];
      const finish = (aborted: boolean): void => {
        if (finished) {
          return;
        }
        finished = true;
        stopDeadline();
        stopAbort();
        for (const evt of readyEvents) {
          video.removeEventListener(evt, onReady);
        }
        video.removeEventListener("error", onError);
        if (aborted) {
          reject(createAbortError("Static export aborted"));
        } else {
          resolve();
        }
      };

      function onReady(): void {
        if (isVideoReady()) {
          finish(false);
        }
      }

      function onError(): void {
        finish(false);
      }

      stopDeadline = deadline.onExpire(() => finish(false));
      stopAbort = onAbort(() => finish(true));
      if (finished) {
        return;
      }
      for (const evt of readyEvents) {
        video.addEventListener(evt, onReady);
      }
      video.addEventListener("error", onError);
    }));
  }

  const doc = content.doc;
  if (doc?.defaultView && doc.fonts) {
    waits.push(waitWithDeadline(
      doc.fonts.ready.then(() => undefined, () => undefined),
      deadline,
      onAbort,
      isAborted,
    ));
  }

  if (waits.length > 0) {
    await Promise.all(waits);
  }
}

function promoteLazyWebFrames(content: HTMLElement): void {
  for (const frame of Array.from(content.querySelectorAll<HTMLIFrameElement>("iframe"))) {
    if (frame.getAttribute("loading") === "lazy") {
      frame.setAttribute("loading", "eager");
    }
  }
}

interface TrackedWebFrame {
  settled: boolean;
  loaded: boolean;
  detach: () => void;
}

interface WebFrameTracker {
  scan(): void;
  wait(
    deadline: UnifiedDeadline,
    onAbort: (cb: () => void) => () => void,
    isAborted: () => boolean,
  ): Promise<void>;
  dispose(): void;
}

/** Tracks mounted live iframes from creation so fast loads are never missed before waiting. */
function createWebFrameTracker(content: HTMLElement): WebFrameTracker {
  const frames = new Map<HTMLIFrameElement, TrackedWebFrame>();
  const waiters = new Set<() => void>();
  let observer: MutationObserver | null = null;
  let disposed = false;

  const notifyIfAllSettled = (): void => {
    for (const entry of frames.values()) {
      if (!entry.settled) {
        return;
      }
    }
    const pending = [...waiters];
    waiters.clear();
    for (const cb of pending) {
      cb();
    }
  };

  const trackFrame = (frame: HTMLIFrameElement): void => {
    if (disposed || frames.has(frame)) {
      return;
    }
    if (!frame.getAttribute("src")) {
      return;
    }
    if (frame.getAttribute("loading") === "lazy") {
      frame.setAttribute("loading", "eager");
    }
    const entry: TrackedWebFrame = {
      settled: false,
      loaded: false,
      detach: () => {},
    };
    const onLoad = (): void => {
      if (entry.settled) return;
      entry.settled = true;
      entry.loaded = true;
      entry.detach();
      notifyIfAllSettled();
    };
    const onError = (): void => {
      if (entry.settled) return;
      entry.settled = true;
      entry.loaded = false;
      entry.detach();
      notifyIfAllSettled();
    };
    entry.detach = (): void => {
      frame.removeEventListener("load", onLoad);
      frame.removeEventListener("error", onError);
    };
    frame.addEventListener("load", onLoad);
    frame.addEventListener("error", onError);
    frames.set(frame, entry);
  };

  const scan = (): void => {
    if (disposed) {
      return;
    }
    for (const frame of Array.from(content.querySelectorAll<HTMLIFrameElement>("iframe"))) {
      trackFrame(frame);
    }
  };

  const ObserverCtor = (content.win as (Window & typeof window) | undefined)?.MutationObserver;
  if (typeof ObserverCtor === "function") {
    observer = new ObserverCtor(() => {
      scan();
    });
    observer.observe(content, { childList: true, subtree: true });
  }

  const waitDelay = (
    delayMs: number,
    deadline: UnifiedDeadline,
    onAbort: (cb: () => void) => () => void,
    isAborted: () => boolean,
  ): Promise<void> => {
    if (isAborted()) {
      return Promise.reject(createAbortError("Static export aborted"));
    }
    if (delayMs <= 0 || deadline.isExpired()) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let timer = 0;
      let stopDeadline = (): void => {};
      let stopAbort = (): void => {};

      const finish = (aborted: boolean): void => {
        if (finished) return;
        finished = true;
        if (timer) {
          content.win.clearTimeout(timer);
          timer = 0;
        }
        stopDeadline();
        stopAbort();
        if (aborted) {
          reject(createAbortError("Static export aborted"));
        } else {
          resolve();
        }
      };

      stopDeadline = deadline.onExpire(() => finish(false));
      stopAbort = onAbort(() => finish(true));
      if (finished) return;
      timer = content.win.setTimeout(() => {
        timer = 0;
        finish(false);
      }, delayMs);
    });
  };

  const wait = async (
    deadline: UnifiedDeadline,
    onAbort: (cb: () => void) => () => void,
    isAborted: () => boolean,
  ): Promise<void> => {
    scan();
    if (isAborted()) {
      throw createAbortError("Static export aborted");
    }
    if (frames.size === 0 || deadline.isExpired()) {
      return;
    }

    const hasPending = (): boolean => {
      for (const entry of frames.values()) {
        if (!entry.settled) return true;
      }
      return false;
    };

    if (hasPending()) {
      await new Promise<void>((resolve, reject) => {
        let finished = false;
        let timer = 0;
        let stopDeadline = (): void => {};
        let stopAbort = (): void => {};

        const finish = (aborted: boolean): void => {
          if (finished) return;
          finished = true;
          waiters.delete(onAllSettled);
          if (timer) {
            content.win.clearTimeout(timer);
            timer = 0;
          }
          stopDeadline();
          stopAbort();
          if (aborted) {
            reject(createAbortError("Static export aborted"));
          } else {
            resolve();
          }
        };

        const onAllSettled = (): void => finish(false);

        stopDeadline = deadline.onExpire(() => finish(false));
        stopAbort = onAbort(() => finish(true));
        if (finished) return;
        if (!hasPending()) {
          finish(false);
          return;
        }
        waiters.add(onAllSettled);
        timer = content.win.setTimeout(() => {
          timer = 0;
          finish(false);
        }, WEB_FRAME_LOAD_TIMEOUT_MS);
      });
    }

    if (isAborted()) {
      throw createAbortError("Static export aborted");
    }
    let anyLoaded = false;
    for (const entry of frames.values()) {
      if (entry.loaded) {
        anyLoaded = true;
        break;
      }
    }
    if (anyLoaded && !deadline.isExpired()) {
      await waitDelay(WEB_FRAME_SETTLE_MS, deadline, onAbort, isAborted);
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    observer?.disconnect();
    observer = null;
    waiters.clear();
    for (const entry of frames.values()) {
      entry.detach();
    }
    frames.clear();
  };

  return { scan, wait, dispose };
}

/** Splits only top-level lists adjacent to surviving floats so items past the float bottom regain full width. */
function wrapAdjacentPrintLists(content: HTMLElement): () => void {
  if (!content.querySelector(".vml-layout--wrap")) {
    return () => {};
  }
  const children = Array.from(content.children).filter((el): el is HTMLElement => el.nodeType === 1);
  const kinds = children.map((el): "float" | "list" | "clear" | "other" => {
    if (el.hasAttribute("data-vml-print")) {
      return el.querySelector(":scope > .vml-layout--wrap") ? "float" : "clear";
    }
    if (el.tagName === "HR" || el.tagName === "PRE") {
      return "clear";
    }
    if (el.tagName === "UL" || el.tagName === "OL" || (el.tagName === "BLOCKQUOTE" && el.querySelector(":scope > ul, :scope > ol"))) {
      return "list";
    }
    return "other";
  });
  const targets: HTMLElement[] = [];
  for (const index of listIndicesBesideFloats(kinds)) {
    const el = children[index];
    if (el.tagName === "UL" || el.tagName === "OL") {
      targets.push(el);
    } else {
      targets.push(...Array.from(el.querySelectorAll<HTMLElement>(":scope > ul, :scope > ol")));
    }
  }
  return targets.length > 0 ? wrapPrintLists(targets) : () => {};
}
