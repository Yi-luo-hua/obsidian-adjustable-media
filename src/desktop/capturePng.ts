import type { ExportApiV1, ExportRange, StaticExportHandle } from "../export/contract.ts";
import { t } from "../view/messages.ts";
import { desktopCaptureBridge, type DesktopCaptureBridge } from "./electronCapture.ts";
import {
  DEFAULT_TILE_OVERLAP_CSS_PX,
  calibrateCaptureScale,
  colorsMatchWithinTolerance,
  computeHorizontalCrop,
  computeTileCopySlice,
  cssToPx,
  intersectSliceWithPart,
  planPngParts,
  planTileScrollPositions,
  rgbToCss,
  sentinelColorForTile,
  type CaptureScale,
  type PngPartSpec,
  type RgbColor,
} from "./pngTiles.ts";

export const DEFAULT_PNG_SHEET_WIDTH_CSS = 800;
export const DEFAULT_PNG_SHEET_PAD_CSS = 32;

const SENTINEL_MAX_ATTEMPTS = 4;
const SENTINEL_RETRY_DELAY_MS = 40;
const WEB_FRAME_WARMUP_SETTLE_MS = 1_200;

export interface PngCaptureLabels {
  readonly preparing: string;
  readonly capturing: (current: number, total: number) => string;
  readonly saving: string;
  readonly cancel: string;
}

export interface PngCaptureOptions {
  readonly source: string;
  readonly range?: ExportRange;
  readonly sourcePath: string;
  readonly cssClasses?: readonly string[];
  readonly dir?: "ltr" | "rtl";
  /** Target window where the export overlay mounts (may be a pop-out window). */
  readonly win: Window;
  /** Document of `win` (defaults to `win.document`). */
  readonly doc?: Document;
  /** Main vault window for fallback if `win` is a pop-out whose webContents cannot be verified. */
  readonly fallbackWin?: Window;
  /** Document of `fallbackWin` (defaults to `fallbackWin.document`). */
  readonly fallbackDoc?: Document;
  readonly sheetWidthCss?: number;
  readonly padXCss?: number;
  readonly padYCss?: number;
  readonly overlapCss?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly labels?: PngCaptureLabels;
}

export interface PngCapturePart {
  readonly index: number;
  readonly total: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly data: Uint8Array<ArrayBuffer>;
}

type FallbackReason = "bridge-unavailable" | "sentinel-mismatch";

class WindowCaptureFallbackError extends Error {
  readonly reason: FallbackReason;

  constructor(reason: FallbackReason, message: string) {
    super(message);
    this.name = "WindowCaptureFallbackError";
    this.reason = reason;
  }
}

export function createAbortError(message = "PNG export canceled."): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw isAbortError(signal.reason) ? (signal.reason as Error) : createAbortError();
  }
}

function defaultLabels(): PngCaptureLabels {
  return {
    preparing: t("exportPngPreparing"),
    capturing: (current, total) => t("exportPngCapturing", { current: String(current), total: String(total) }),
    saving: t("exportPngSaving"),
    cancel: t("cancel"),
  };
}

function waitAnimationFrames(win: Window, count: number, signal: AbortSignal): Promise<void> {
  if (count <= 0) return Promise.resolve();
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    let remaining = count;
    let rafId: number | null = null;
    const onAbort = (): void => {
      if (rafId !== null) {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
      signal.removeEventListener("abort", onAbort);
      reject(isAbortError(signal.reason) ? (signal.reason as Error) : createAbortError());
    };
    const tick = (): void => {
      rafId = null;
      remaining -= 1;
      if (signal.aborted) {
        onAbort();
        return;
      }
      if (remaining <= 0) {
        signal.removeEventListener("abort", onAbort);
        resolve();
        return;
      }
      rafId = win.requestAnimationFrame(tick);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    rafId = win.requestAnimationFrame(tick);
  });
}

function waitDelay(win: Window, ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    let timer: number | null = null;
    const onAbort = (): void => {
      if (timer !== null) {
        win.clearTimeout(timer);
        timer = null;
      }
      signal.removeEventListener("abort", onAbort);
      reject(isAbortError(signal.reason) ? (signal.reason as Error) : createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    timer = win.setTimeout(() => {
      timer = null;
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
  });
}

type DecodedBitmap = ImageBitmap & { close?: () => void };

async function decodePngBitmap(win: Window, bytes: Uint8Array<ArrayBuffer>): Promise<DecodedBitmap> {
  const winGlobals = win as Window & {
    createImageBitmap?: typeof createImageBitmap;
    Blob?: typeof Blob;
  };
  const BlobCtor = typeof winGlobals.Blob === "function" ? winGlobals.Blob : Blob;
  const blob = new BlobCtor([bytes], { type: "image/png" });
  return typeof winGlobals.createImageBitmap === "function"
    ? winGlobals.createImageBitmap(blob)
    : createImageBitmap(blob);
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), "image/png");
  });
  if (!blob) {
    throw new Error("Failed to encode PNG output from canvas.");
  }
  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

function createOffscreenCanvas(win: Window, doc: Document): HTMLCanvasElement {
  const winGlobals = win as Window & { createEl?: typeof createEl };
  if (typeof winGlobals.createEl === "function") {
    return winGlobals.createEl("canvas");
  }
  const docWin = doc.defaultView as (Window & { createEl?: typeof createEl }) | null;
  if (typeof docWin?.createEl === "function") {
    return docWin.createEl("canvas");
  }
  return doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas") as HTMLCanvasElement;
}

function sampleSentinelRgb(
  sentinelCtx: CanvasRenderingContext2D,
  bitmap: DecodedBitmap,
  sentinelRect: DOMRect,
  scale: CaptureScale,
): RgbColor {
  const centerXCss = sentinelRect.left + sentinelRect.width / 2;
  const centerYCss = sentinelRect.top + sentinelRect.height / 2;
  const sampleX = Math.max(0, Math.min(bitmap.width - 1, Math.floor(centerXCss * scale.scaleX)));
  const sampleY = Math.max(0, Math.min(bitmap.height - 1, Math.floor(centerYCss * scale.scaleY)));
  sentinelCtx.clearRect(0, 0, 1, 1);
  sentinelCtx.drawImage(bitmap, sampleX, sampleY, 1, 1, 0, 0, 1, 1);
  const pixel = sentinelCtx.getImageData(0, 0, 1, 1).data;
  return [pixel[0], pixel[1], pixel[2]];
}

function normalizedCssClasses(classes: readonly string[] | undefined): string[] {
  if (!classes || classes.length === 0) return [];
  const result: string[] = [];
  for (const entry of classes) {
    for (const token of entry.split(/\s+/)) {
      if (token) result.push(token);
    }
  }
  return result;
}

interface VerifiedTileCapture {
  readonly bitmap: DecodedBitmap;
  readonly scale: CaptureScale;
}

async function captureVerifiedTile(
  win: Window,
  hostEl: HTMLElement,
  sentinelEl: HTMLElement,
  sentinelCtx: CanvasRenderingContext2D,
  expectedRgb: RgbColor,
  bridge: DesktopCaptureBridge,
  signal: AbortSignal,
): Promise<VerifiedTileCapture> {
  hostEl.setCssProps({ "--vml-png-sentinel-color": rgbToCss(expectedRgb) });

  for (let attempt = 0; attempt < SENTINEL_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await waitDelay(win, SENTINEL_RETRY_DELAY_MS, signal);
    }
    await waitAnimationFrames(win, 2, signal);
    throwIfAborted(signal);

    const pngBytes = await bridge.captureViewportPng(win);
    throwIfAborted(signal);
    if (!pngBytes) {
      throw new WindowCaptureFallbackError(
        "bridge-unavailable",
        "No matching Electron webContents was available for this window.",
      );
    }
    if (pngBytes.byteLength === 0) {
      continue;
    }

    let bitmap: DecodedBitmap;
    try {
      bitmap = await decodePngBitmap(win, pngBytes);
    } catch (error) {
      throwIfAborted(signal);
      if (isAbortError(error)) throw error;
      continue;
    }

    try {
      throwIfAborted(signal);
      if (bitmap.width <= 0 || bitmap.height <= 0) {
        bitmap.close?.();
        continue;
      }
      const scale = calibrateCaptureScale(
        bitmap.width,
        bitmap.height,
        win.innerWidth,
        win.innerHeight,
        win.devicePixelRatio,
      );
      const sentinelRect = sentinelEl.getBoundingClientRect();
      const actualRgb = sampleSentinelRgb(sentinelCtx, bitmap, sentinelRect, scale);
      if (colorsMatchWithinTolerance(actualRgb, expectedRgb)) {
        return { bitmap, scale };
      }
      bitmap.close?.();
    } catch (error) {
      bitmap.close?.();
      throw error;
    }
  }

  throw new WindowCaptureFallbackError(
    "sentinel-mismatch",
    "Captured viewport did not match the PNG export color sentinel.",
  );
}

async function captureInWindow(
  options: PngCaptureOptions,
  win: Window,
  doc: Document,
  render: ExportApiV1["render"],
  onPart: (part: PngCapturePart) => Promise<void> | void,
  bridge: DesktopCaptureBridge,
): Promise<{ partCount: number }> {
  const labels = options.labels ?? defaultLabels();
  const controller = new AbortController();
  const { signal } = controller;

  const onExternalAbort = (): void => {
    controller.abort(isAbortError(options.signal?.reason) ? options.signal?.reason : createAbortError());
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
      throwIfAborted(signal);
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const hostEl = doc.body.createDiv({ cls: "vml-png-host" });
  const barEl = hostEl.createDiv({ cls: "vml-png-bar" });
  const statusEl = barEl.createSpan({ cls: "vml-png-status", text: labels.preparing });
  const cancelBtn = barEl.createEl("button", {
    cls: "vml-png-cancel",
    text: labels.cancel,
    attr: { type: "button" },
  });
  const sentinelEl = barEl.createDiv({
    cls: "vml-png-sentinel",
    attr: { "aria-hidden": "true" },
  });

  const viewportEl = hostEl.createDiv({ cls: "vml-png-viewport" });
  const sheetEl = viewportEl.createDiv({
    cls: ["vml-png-sheet", "markdown-rendered", "markdown-preview-view", ...normalizedCssClasses(options.cssClasses)],
  });
  if (options.dir) {
    sheetEl.setAttribute("dir", options.dir);
  }

  const targetWidth = options.sheetWidthCss ?? DEFAULT_PNG_SHEET_WIDTH_CSS;
  const clampedWidth = Math.max(1, Math.min(targetWidth, Math.floor(win.innerWidth || targetWidth)));
  const padX = options.padXCss ?? DEFAULT_PNG_SHEET_PAD_CSS;
  const padY = options.padYCss ?? DEFAULT_PNG_SHEET_PAD_CSS;
  let sentinelStep = 0;

  hostEl.setCssProps({
    "--vml-png-sheet-width": `${clampedWidth}px`,
    "--vml-png-sheet-pad-x": `${padX}px`,
    "--vml-png-sheet-pad-y": `${padY}px`,
    "--vml-png-sentinel-color": rgbToCss(sentinelColorForTile(sentinelStep)),
  });

  const onCancelClick = (): void => {
    controller.abort(createAbortError());
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      controller.abort(createAbortError());
    }
  };
  const onBlockViewportScroll = (event: Event): void => {
    event.preventDefault();
  };

  cancelBtn.addEventListener("click", onCancelClick);
  win.addEventListener("keydown", onKeyDown, true);
  viewportEl.addEventListener("wheel", onBlockViewportScroll, { passive: false });
  viewportEl.addEventListener("touchmove", onBlockViewportScroll, { passive: false });

  let handle: StaticExportHandle | null = null;
  let sentinelCanvas: HTMLCanvasElement | null = null;
  const activePart: {
    canvas: HTMLCanvasElement | null;
    ctx: CanvasRenderingContext2D | null;
    writtenRows: number;
  } = { canvas: null, ctx: null, writtenRows: 0 };

  try {
    handle = render({
      source: options.source,
      range: options.range,
      sourcePath: options.sourcePath,
      container: sheetEl,
      mode: "continuous",
      signal,
      timeoutMs: options.timeoutMs,
      waitForVideoFrames: true,
      renderWebEmbeds: true,
    });

    await handle.ready;
    throwIfAborted(signal);

    hostEl.classList.add("vml-png-host--capturing");
    viewportEl.scrollTop = 0;
    await waitAnimationFrames(win, 2, signal);
    throwIfAborted(signal);

    const initialViewportRect = viewportEl.getBoundingClientRect();
    const initialSheetRect = sheetEl.getBoundingClientRect();
    const viewportHeightCss = initialViewportRect.height > 0 ? initialViewportRect.height : viewportEl.clientHeight;
    const sheetHeightCss = initialSheetRect.height > 0 && Math.abs(sheetEl.scrollHeight - initialSheetRect.height) <= 2
      ? initialSheetRect.height
      : Math.max(initialSheetRect.height, sheetEl.scrollHeight);
    const sheetOffsetCss = Math.max(0, initialSheetRect.top - initialViewportRect.top);

    if (initialSheetRect.width <= 0 || sheetHeightCss <= 0 || viewportHeightCss <= 0) {
      throw new Error("PNG export container measured zero dimensions.");
    }

    const overlapCss = options.overlapCss ?? DEFAULT_TILE_OVERLAP_CSS_PX;
    const scrollPlan = planTileScrollPositions(sheetHeightCss + sheetOffsetCss, viewportHeightCss, overlapCss);
    if (scrollPlan.length === 0) {
      throw new Error("PNG export produced an empty tile plan.");
    }

    sentinelCanvas = createOffscreenCanvas(win, doc);
    sentinelCanvas.width = 1;
    sentinelCanvas.height = 1;
    const sentinelCtx = sentinelCanvas.getContext("2d", { willReadFrequently: true });
    if (!sentinelCtx) {
      throw new Error("Failed to acquire 2D canvas context for sentinel verification.");
    }

    let srcX = 0;
    let widthPx = 0;
    let totalHeightPx = 0;
    let frozenScaleY = 1;
    let baseline: {
      readonly bitmapWidth: number;
      readonly bitmapHeight: number;
      readonly scaleX: number;
      readonly scaleY: number;
      readonly sheetWidthCss: number;
      readonly sheetHeightCss: number;
      readonly viewportHeightCss: number;
    } | null = null;
    let parts: PngPartSpec[] = [];
    let activePartIdx = 0;
    let emittedHeightPx = 0;
    let emittedParts = 0;
    let prevActualScrollTopCss = -1;

    const ensurePartCanvas = (part: PngPartSpec): CanvasRenderingContext2D => {
      if (!activePart.canvas || !activePart.ctx) {
        const canvas = createOffscreenCanvas(win, doc);
        canvas.width = widthPx;
        canvas.height = part.heightPx;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Failed to acquire 2D canvas context for PNG part.");
        }
        activePart.canvas = canvas;
        activePart.ctx = ctx;
        activePart.writtenRows = 0;
      }
      return activePart.ctx;
    };

    const flushActivePart = async (part: PngPartSpec, actualHeightPx: number): Promise<void> => {
      const currentCanvas = activePart.canvas;
      if (!currentCanvas) return;
      let encodeCanvas = currentCanvas;
      let trimCanvas: HTMLCanvasElement | null = null;
      if (actualHeightPx > 0 && actualHeightPx < part.heightPx) {
        trimCanvas = createOffscreenCanvas(win, doc);
        trimCanvas.width = widthPx;
        trimCanvas.height = actualHeightPx;
        const trimCtx = trimCanvas.getContext("2d");
        if (trimCtx) {
          trimCtx.drawImage(currentCanvas, 0, 0, widthPx, actualHeightPx, 0, 0, widthPx, actualHeightPx);
          encodeCanvas = trimCanvas;
        }
      }

      statusEl.textContent = labels.saving;
      const data = await canvasToPngBytes(encodeCanvas);
      currentCanvas.width = 0;
      currentCanvas.height = 0;
      activePart.canvas = null;
      activePart.ctx = null;
      if (trimCanvas) {
        trimCanvas.width = 0;
        trimCanvas.height = 0;
      }
      activePart.writtenRows = 0;

      throwIfAborted(signal);
      await onPart({
        index: part.index,
        total: parts.length,
        widthPx,
        heightPx: actualHeightPx,
        data,
      });
      emittedParts += 1;
      activePartIdx += 1;
    };

    const allWebFrames = Array.from(sheetEl.querySelectorAll("iframe"));
    const warmedWebFrames = new WeakSet<HTMLIFrameElement>();

    const warmVisibleWebFrames = async (): Promise<void> => {
      if (allWebFrames.length === 0) return;
      const vpRect = viewportEl.getBoundingClientRect();
      const newlyVisible: HTMLIFrameElement[] = [];
      for (const frame of allWebFrames) {
        if (warmedWebFrames.has(frame)) continue;
        const rect = frame.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom > vpRect.top && rect.top < vpRect.bottom) {
          newlyVisible.push(frame);
        }
      }
      if (newlyVisible.length === 0) return;
      for (const frame of newlyVisible) {
        warmedWebFrames.add(frame);
      }
      // Cross-origin iframes run in out-of-process renderers (OOPIFs) whose compositors can stay idle
      // until the frame enters the viewport and a surface capture triggers presentation.
      await waitAnimationFrames(win, 2, signal);
      throwIfAborted(signal);
      await bridge.captureViewportPng(win);
      throwIfAborted(signal);
      await waitDelay(win, WEB_FRAME_WARMUP_SETTLE_MS, signal);
      await waitAnimationFrames(win, 2, signal);
      throwIfAborted(signal);
    };

    for (let i = 0; i < scrollPlan.length; i += 1) {
      throwIfAborted(signal);
      statusEl.textContent = labels.capturing(i + 1, scrollPlan.length);
      viewportEl.scrollTop = scrollPlan[i];
      await warmVisibleWebFrames();
      sentinelStep += 1;
      const expectedRgb = sentinelColorForTile(sentinelStep);

      const { bitmap, scale } = await captureVerifiedTile(
        win,
        hostEl,
        sentinelEl,
        sentinelCtx,
        expectedRgb,
        bridge,
        signal,
      );

      try {
        throwIfAborted(signal);
        const currentViewportRect = viewportEl.getBoundingClientRect();
        const currentSheetRect = sheetEl.getBoundingClientRect();
        const currentSheetHeightCss = currentSheetRect.height > 0 && Math.abs(sheetEl.scrollHeight - currentSheetRect.height) <= 2
          ? currentSheetRect.height
          : Math.max(currentSheetRect.height, sheetEl.scrollHeight);
        const currentViewportHeightCss = currentViewportRect.height > 0 ? currentViewportRect.height : viewportEl.clientHeight;
        const rawScrollTopCss = viewportEl.scrollTop;
        const actualScrollTopCss = Math.max(0, rawScrollTopCss - sheetOffsetCss);

        if (i === 0) {
          frozenScaleY = scale.scaleY;
          baseline = {
            bitmapWidth: bitmap.width,
            bitmapHeight: bitmap.height,
            scaleX: scale.scaleX,
            scaleY: scale.scaleY,
            sheetWidthCss: currentSheetRect.width,
            sheetHeightCss: currentSheetHeightCss,
            viewportHeightCss: currentViewportHeightCss,
          };
          const crop = computeHorizontalCrop(currentSheetRect.left, currentSheetRect.width, bitmap.width, scale.scaleX);
          srcX = crop.srcX;
          widthPx = crop.widthPx;
          totalHeightPx = cssToPx(sheetHeightCss, frozenScaleY);
          parts = planPngParts(totalHeightPx, widthPx);
          if (widthPx <= 0 || totalHeightPx <= 0 || parts.length === 0) {
            throw new Error("PNG export produced empty image dimensions.");
          }
        } else if (baseline) {
          if (
            Math.abs(bitmap.width - baseline.bitmapWidth) > 1
            || Math.abs(bitmap.height - baseline.bitmapHeight) > 2
            || Math.abs(scale.scaleX - baseline.scaleX) > 1e-3
            || Math.abs(scale.scaleY - baseline.scaleY) > 1e-3
            || Math.abs(currentSheetRect.width - baseline.sheetWidthCss) > 1
            || Math.abs(currentSheetHeightCss - baseline.sheetHeightCss) > 2
            || Math.abs(currentViewportHeightCss - baseline.viewportHeightCss) > 2
          ) {
            throw new Error("PNG export aborted because window size, scale, or layout geometry changed mid-capture.");
          }
        }

        const maxScrollCss = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
        const cannotAdvance = i > 0 && rawScrollTopCss <= prevActualScrollTopCss;
        const isLastTile = i === scrollPlan.length - 1 || rawScrollTopCss >= maxScrollCss - 0.5 || cannotAdvance;
        prevActualScrollTopCss = rawScrollTopCss;

        const topPadInViewportCss = Math.max(0, sheetOffsetCss - rawScrollTopCss);
        const slice = computeTileCopySlice({
          sheetHeightCss,
          viewportHeightCss: Math.max(0, viewportHeightCss - topPadInViewportCss),
          viewportTopCss: currentViewportRect.top + topPadInViewportCss,
          bitmapHeightPx: bitmap.height,
          actualScrollTopCss,
          scaleY: frozenScaleY,
          emittedHeightPx,
          isLastTile,
          overlapCss,
        });

        if (slice.heightPx > 0) {
          if (slice.dstY !== emittedHeightPx) {
            throw new Error(`PNG export detected a vertical tile gap (${emittedHeightPx} -> ${slice.dstY}).`);
          }
          if (srcX + widthPx > bitmap.width) {
            throw new Error("PNG export crop bounds exceeded the captured tile width.");
          }
          for (let partIndex = activePartIdx; partIndex < parts.length; partIndex += 1) {
            const part = parts[partIndex];
            const hit = intersectSliceWithPart(slice, part);
            if (!hit) {
              if (part.startY >= slice.dstY + slice.heightPx) break;
              continue;
            }
            const ctx = ensurePartCanvas(part);
            ctx.drawImage(bitmap, srcX, hit.srcY, widthPx, hit.heightPx, 0, hit.dstY, widthPx, hit.heightPx);
            activePart.writtenRows = Math.max(activePart.writtenRows, hit.dstY + hit.heightPx);
            if (activePart.writtenRows >= part.heightPx) {
              await flushActivePart(part, part.heightPx);
            }
          }
        }

        emittedHeightPx = slice.nextEmittedHeightPx;
        if (emittedHeightPx >= slice.totalHeightPx || isLastTile) {
          break;
        }
      } finally {
        bitmap.close?.();
      }
    }

    // Allow up to 3 CSS px tolerance for Chromium fractional-DPI scrollTop/scrollHeight clamping at the bottom edge.
    const completionTolerancePx = Math.max(4, Math.ceil(frozenScaleY * 3));
    if (totalHeightPx <= 0 || emittedHeightPx < totalHeightPx - completionTolerancePx) {
      throw new Error(`PNG export stopped before capturing the full note height (${emittedHeightPx}/${totalHeightPx}px).`);
    }

    if (activePart.canvas && activePartIdx < parts.length && activePart.writtenRows > 0) {
      await flushActivePart(parts[activePartIdx], activePart.writtenRows);
    }

    const missedNonTrivialPart = activePartIdx < parts.length
      && parts[activePartIdx].startY < totalHeightPx - completionTolerancePx;
    if (emittedParts === 0 || missedNonTrivialPart) {
      throw new Error(`PNG export produced incomplete image parts (${emittedParts}/${parts.length}).`);
    }

    return { partCount: emittedParts };
  } finally {
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
    cancelBtn.removeEventListener("click", onCancelClick);
    win.removeEventListener("keydown", onKeyDown, true);
    viewportEl.removeEventListener("wheel", onBlockViewportScroll);
    viewportEl.removeEventListener("touchmove", onBlockViewportScroll);
    if (activePart.canvas) {
      activePart.canvas.width = 0;
      activePart.canvas.height = 0;
    }
    if (sentinelCanvas) {
      sentinelCanvas.width = 0;
      sentinelCanvas.height = 0;
    }
    try {
      handle?.dispose();
    } finally {
      hostEl.remove();
    }
  }
}

/**
 * Render a note snapshot in continuous static-export mode, capture native-pixel tiles with
 * per-tile color-sentinel verification, stitch/split into one or more PNG buffers, and emit
 * each part via `onPart`. If `options.win` is a pop-out window whose webContents cannot be
 * verified, cleans up and falls back cleanly to `options.fallbackWin`.
 */
export async function captureNoteAsPng(
  options: PngCaptureOptions,
  render: ExportApiV1["render"],
  onPart: (part: PngCapturePart) => Promise<void> | void,
  bridge: DesktopCaptureBridge = desktopCaptureBridge,
): Promise<{ partCount: number }> {
  const canFallback = options.fallbackWin !== undefined && options.fallbackWin !== options.win;
  let emittedAnyPart = false;
  const trackedOnPart = async (part: PngCapturePart): Promise<void> => {
    emittedAnyPart = true;
    await onPart(part);
  };

  try {
    return await captureInWindow(
      options,
      options.win,
      options.doc ?? options.win.document,
      render,
      trackedOnPart,
      bridge,
    );
  } catch (error) {
    if (
      canFallback
      && !emittedAnyPart
      && error instanceof WindowCaptureFallbackError
      && !options.signal?.aborted
    ) {
      const mainWin = options.fallbackWin;
      if (mainWin) {
        return await captureInWindow(
          options,
          mainWin,
          options.fallbackDoc ?? mainWin.document,
          render,
          onPart,
          bridge,
        );
      }
    }
    throw error;
  }
}
