import assert from "node:assert/strict";
import { test } from "node:test";

import { mockedModule } from "./support/mockedModule.ts";
import type { ExportApiV1, StaticExportHandle, StaticExportRequest } from "../src/export/contract.ts";
import type { DesktopCaptureBridge, SaveDialogResult } from "../src/desktop/electronCapture.ts";
import type { PngCaptureOptions, PngCapturePart } from "../src/desktop/capturePng.ts";

interface CapturePngModule {
  captureNoteAsPng: (
    options: PngCaptureOptions,
    render: ExportApiV1["render"],
    onPart: (part: PngCapturePart) => Promise<void> | void,
    bridge?: DesktopCaptureBridge,
  ) => Promise<{ partCount: number }>;
  isAbortError: (error: unknown) => boolean;
}

interface ElectronCaptureModule {
  captureViewportPng: (win: Window) => Promise<Uint8Array<ArrayBuffer> | null>;
  pickSavePngPath: (
    win: Window,
    defaultFileName: string,
    title: string,
    defaultDir?: string,
  ) => Promise<SaveDialogResult>;
  allocateExternalPartPaths: (win: Window, chosenFilePath: string, partCount: number) => Promise<string[]>;
  writeExternalPngFile: (
    win: Window,
    filePath: string,
    data: Uint8Array<ArrayBuffer>,
    exclusive?: boolean,
  ) => Promise<void>;
}

interface FakeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface FakeBitmap {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  closed: boolean;
  close(): void;
}

interface FakeDomInfo {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string | number | boolean | null>;
}

interface FakeElement {
  readonly tagName: string;
  readonly classList: {
    add(...tokens: string[]): void;
    remove(...tokens: string[]): void;
    contains(token: string): boolean;
    values(): string[];
  };
  readonly attributes: Map<string, string>;
  readonly cssProps: Record<string, string>;
  readonly children: FakeElement[];
  readonly listeners: Map<string, Set<(event: unknown) => void>>;
  parentNode: FakeElement | null;
  textContent: string;
  scrollTopValue: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  width: number;
  height: number;
  appendChild(child: FakeElement): FakeElement;
  removeChild(child: FakeElement): FakeElement;
  remove(): void;
  createEl(tag: string, info?: FakeDomInfo | string): FakeElement;
  createDiv(info?: FakeDomInfo | string): FakeElement;
  createSpan(info?: FakeDomInfo | string): FakeElement;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  setCssProps(props: Record<string, string>): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  dispatch(type: string, event?: unknown): void;
  getBoundingClientRect(): FakeRect;
  querySelector(selector: string): FakeElement | null;
  querySelectorAll(selector: string): FakeElement[];
  getContext?(type: string): FakeCanvasContext | null;
  toBlob?(callback: (blob: Blob | null) => void, type?: string): void;
  findByClass(cls: string): FakeElement | null;
}

interface FakeCanvasContext {
  clearRect(x: number, y: number, w: number, h: number): void;
  drawImage(
    source: FakeBitmap | FakeElement,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
}

function parseRgbCss(value: string | undefined): [number, number, number] {
  const match = value?.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function encodeFakePngPayload(width: number, height: number, pixels: Uint8Array): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(8 + pixels.byteLength);
  const view = new DataView(buf);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  const out = new Uint8Array(buf);
  out.set(pixels, 8);
  return out;
}

function decodeFakePngPayload(bytes: Uint8Array): FakeBitmap {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const pixels = new Uint8Array(bytes.slice(8));
  return {
    width,
    height,
    pixels,
    closed: false,
    close() {
      this.closed = true;
    },
  };
}

interface FakeWindowHarness {
  readonly win: Window;
  readonly doc: Document;
  readonly body: FakeElement;
  readonly keydownListeners: Set<(event: unknown) => void>;
  readonly bitmaps: FakeBitmap[];
  dispatchKeyDown(key: string): { defaultPrevented: boolean; stopped: boolean };
  currentHost(): FakeElement | null;
  renderFrame(overrideSentinel?: [number, number, number]): Uint8Array<ArrayBuffer>;
}

function createFakeWindow(config: {
  name: string;
  innerWidth?: number;
  innerHeight?: number;
  devicePixelRatio?: number;
  sheetHeightCss?: number;
  barHeightCss?: number;
  freezeScrollTop?: boolean;
  maxScrollShortfallCss?: number;
  omitWinCreateEl?: boolean;
}): FakeWindowHarness {
  const innerWidth = config.innerWidth ?? 1000;
  const innerHeight = config.innerHeight ?? 536;
  const dpr = config.devicePixelRatio ?? 1.25;
  const sheetHeightCss = config.sheetHeightCss ?? 900;
  const barHeightCss = config.barHeightCss ?? 36;
  const viewportHeightCss = innerHeight - barHeightCss;
  const bitmaps: FakeBitmap[] = [];
  const keydownListeners = new Set<(event: unknown) => void>();

  const makeEl = (tagName: string): FakeElement => {
    const classes = new Set<string>();
    const attributes = new Map<string, string>();
    const cssProps: Record<string, string> = {};
    const children: FakeElement[] = [];
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    let canvasPixels = new Uint8Array(0);
    let canvasWidth = 0;
    let canvasHeight = 0;

    const el: FakeElement = {
      tagName: tagName.toLowerCase(),
      classList: {
        add(...tokens: string[]) {
          for (const token of tokens) classes.add(token);
        },
        remove(...tokens: string[]) {
          for (const token of tokens) classes.delete(token);
        },
        contains(token: string) {
          return classes.has(token);
        },
        values() {
          return [...classes];
        },
      },
      attributes,
      cssProps,
      children,
      listeners,
      parentNode: null,
      textContent: "",
      scrollTopValue: 0,
      get scrollTop() {
        return this.scrollTopValue;
      },
      set scrollTop(value: number) {
        if (config.freezeScrollTop) {
          this.scrollTopValue = 0;
          return;
        }
        const shortfall = config.maxScrollShortfallCss ?? 0;
        const maxScroll = Math.max(0, this.scrollHeight - this.clientHeight - shortfall);
        this.scrollTopValue = Math.max(0, Math.min(value, maxScroll));
      },
      get clientHeight() {
        return classes.has("vml-png-viewport") ? viewportHeightCss : 0;
      },
      set clientHeight(_v: number) {},
      get scrollHeight() {
        if (classes.has("vml-png-viewport") || classes.has("vml-png-sheet")) {
          return sheetHeightCss;
        }
        return 0;
      },
      set scrollHeight(_v: number) {},
      get width() {
        return canvasWidth;
      },
      set width(value: number) {
        canvasWidth = value;
        canvasPixels = new Uint8Array(canvasWidth * canvasHeight * 4);
      },
      get height() {
        return canvasHeight;
      },
      set height(value: number) {
        canvasHeight = value;
        canvasPixels = new Uint8Array(canvasWidth * canvasHeight * 4);
      },
      appendChild(child: FakeElement) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child: FakeElement) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        el.parentNode?.removeChild(el);
      },
      createEl(tag: string, info?: FakeDomInfo | string) {
        const child = makeChild(tag, info);
        el.appendChild(child);
        return child;
      },
      createDiv(info?: FakeDomInfo | string) {
        const child = makeChild("div", info);
        el.appendChild(child);
        return child;
      },
      createSpan(info?: FakeDomInfo | string) {
        const child = makeChild("span", info);
        el.appendChild(child);
        return child;
      },
      setAttribute(name: string, value: string) {
        attributes.set(name, value);
      },
      getAttribute(name: string) {
        return attributes.get(name) ?? null;
      },
      setCssProps(props: Record<string, string>) {
        Object.assign(cssProps, props);
      },
      addEventListener(type: string, listener: (event: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: (event: unknown) => void) {
        listeners.get(type)?.delete(listener);
      },
      dispatch(type: string, event: unknown = {}) {
        for (const fn of [...(listeners.get(type) ?? [])]) {
          fn(event);
        }
      },
      getBoundingClientRect(): FakeRect {
        if (classes.has("vml-png-sentinel")) {
          return { left: 600, top: 6, right: 624, bottom: 30, width: 24, height: 24 };
        }
        if (classes.has("vml-png-viewport")) {
          return { left: 0, top: barHeightCss, right: innerWidth, bottom: innerHeight, width: innerWidth, height: viewportHeightCss };
        }
        if (classes.has("vml-png-sheet")) {
          const width = Math.min(800, innerWidth);
          const left = Math.floor((innerWidth - width) / 2);
          const viewport = el.parentNode;
          const scroll = viewport ? viewport.scrollTop : 0;
          const top = barHeightCss - scroll;
          return { left, top, right: left + width, bottom: top + sheetHeightCss, width, height: sheetHeightCss };
        }
        return { left: 0, top: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
      },
      findByClass(cls: string): FakeElement | null {
        if (classes.has(cls)) return el;
        for (const child of children) {
          const found = child.findByClass(cls);
          if (found) return found;
        }
        return null;
      },
      querySelector(selector: string): FakeElement | null {
        const tag = selector.toUpperCase();
        for (const child of children) {
          if (child.tagName.toUpperCase() === tag) return child;
          const found = child.querySelector(selector);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(selector: string): FakeElement[] {
        const tag = selector.toUpperCase();
        const found: FakeElement[] = [];
        for (const child of children) {
          if (child.tagName.toUpperCase() === tag) found.push(child);
          found.push(...child.querySelectorAll(selector));
        }
        return found;
      },
    };

    if (tagName.toLowerCase() === "canvas") {
      Object.defineProperty(el, "pixels", {
        get() {
          return canvasPixels;
        },
        enumerable: true,
      });
      el.getContext = (type: string): FakeCanvasContext | null => {
        if (type !== "2d") return null;
        return {
          clearRect() {
            canvasPixels.fill(0);
          },
          drawImage(source, sx, sy, sw, sh, dx, dy) {
            const srcW = source.width;
            const srcPixels = "pixels" in source ? source.pixels : new Uint8Array(0);
            for (let row = 0; row < sh; row += 1) {
              for (let col = 0; col < sw; col += 1) {
                const srcOff = ((sy + row) * srcW + (sx + col)) * 4;
                const dstOff = ((dy + row) * canvasWidth + (dx + col)) * 4;
                canvasPixels[dstOff] = srcPixels[srcOff] ?? 0;
                canvasPixels[dstOff + 1] = srcPixels[srcOff + 1] ?? 0;
                canvasPixels[dstOff + 2] = srcPixels[srcOff + 2] ?? 0;
                canvasPixels[dstOff + 3] = srcPixels[srcOff + 3] ?? 255;
              }
            }
          },
          getImageData(x, y, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let row = 0; row < h; row += 1) {
              for (let col = 0; col < w; col += 1) {
                const srcOff = ((y + row) * canvasWidth + (x + col)) * 4;
                const dstOff = (row * w + col) * 4;
                data[dstOff] = canvasPixels[srcOff] ?? 0;
                data[dstOff + 1] = canvasPixels[srcOff + 1] ?? 0;
                data[dstOff + 2] = canvasPixels[srcOff + 2] ?? 0;
                data[dstOff + 3] = canvasPixels[srcOff + 3] ?? 255;
              }
            }
            return { data };
          },
        };
      };
      el.toBlob = (callback) => {
        const bytes = encodeFakePngPayload(canvasWidth, canvasHeight, canvasPixels);
        callback(new Blob([bytes], { type: "image/png" }));
      };
    }

    return el;
  };

  const makeChild = (tag: string, info?: FakeDomInfo | string): FakeElement => {
    const child = makeEl(tag);
    if (typeof info === "string") {
      for (const token of info.split(/\s+/)) if (token) child.classList.add(token);
    } else if (info) {
      if (typeof info.cls === "string") {
        for (const token of info.cls.split(/\s+/)) if (token) child.classList.add(token);
      } else if (Array.isArray(info.cls)) {
        for (const token of info.cls) if (token) child.classList.add(token);
      }
      if (info.text !== undefined) child.textContent = info.text;
      if (info.attr) {
        for (const [key, val] of Object.entries(info.attr)) {
          if (val !== null) child.setAttribute(key, String(val));
        }
      }
    }
    return child;
  };

  const body = makeEl("body");
  let nextRafId = 1;
  const cancelledRafs = new Set<number>();
  let nextTimerId = 1;
  const cancelledTimers = new Set<number>();

  const doc = {
    body,
    createElement(tag: string) {
      return makeEl(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return makeEl(tag);
    },
    createDocumentFragment() {
      return makeEl("fragment");
    },
  } as unknown as Document;

  const win = {
    name: config.name,
    innerWidth,
    innerHeight,
    devicePixelRatio: dpr,
    document: doc,
    Blob,
    ...(config.omitWinCreateEl ? {} : {
      createEl(tag: string, info?: FakeDomInfo | string) {
        return makeChild(tag, info);
      },
    }),
    requestAnimationFrame(cb: () => void) {
      const id = nextRafId++;
      queueMicrotask(() => {
        if (!cancelledRafs.has(id)) {
          cb();
        }
      });
      return id;
    },
    cancelAnimationFrame(id: number) {
      cancelledRafs.add(id);
    },
    setTimeout(cb: () => void) {
      const id = nextTimerId++;
      queueMicrotask(() => {
        if (!cancelledTimers.has(id)) {
          cb();
        }
      });
      return id;
    },
    clearTimeout(id: number) {
      cancelledTimers.add(id);
    },
    addEventListener(type: string, listener: (event: unknown) => void) {
      if (type === "keydown") keydownListeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      if (type === "keydown") keydownListeners.delete(listener);
    },
    async createImageBitmap(blob: Blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.byteLength < 8) {
        throw new Error("Invalid PNG payload");
      }
      const bitmap = decodeFakePngPayload(bytes);
      bitmaps.push(bitmap);
      return bitmap;
    },
  } as unknown as Window;

  const currentHost = (): FakeElement | null => body.findByClass("vml-png-host");

  const renderFrame = (overrideSentinel?: [number, number, number]): Uint8Array<ArrayBuffer> => {
    const bmpW = Math.round(innerWidth * dpr);
    const bmpH = Math.round(innerHeight * dpr);
    const pixels = new Uint8Array(bmpW * bmpH * 4);
    const host = currentHost();
    const sentinelRgb = overrideSentinel ?? parseRgbCss(host?.cssProps["--vml-png-sentinel-color"]);
    const sentinel = host?.findByClass("vml-png-sentinel");
    if (sentinel) {
      const r = sentinel.getBoundingClientRect();
      const x0 = Math.floor(r.left * dpr);
      const x1 = Math.min(bmpW, Math.ceil(r.right * dpr));
      const y0 = Math.floor(r.top * dpr);
      const y1 = Math.min(bmpH, Math.ceil(r.bottom * dpr));
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const off = (y * bmpW + x) * 4;
          pixels[off] = sentinelRgb[0];
          pixels[off + 1] = sentinelRgb[1];
          pixels[off + 2] = sentinelRgb[2];
          pixels[off + 3] = 255;
        }
      }
    }
    // Paint row-encoded sheet pixels inside viewport for stitch verification.
    const viewport = host?.findByClass("vml-png-viewport");
    const sheet = host?.findByClass("vml-png-sheet");
    if (viewport && sheet) {
      const vRect = viewport.getBoundingClientRect();
      const sRect = sheet.getBoundingClientRect();
      const vpTopPx = Math.round(vRect.top * dpr);
      const vpBottomPx = Math.min(bmpH, Math.round(vRect.bottom * dpr));
      const sLeftPx = Math.round(sRect.left * dpr);
      const sRightPx = Math.min(bmpW, Math.round(sRect.right * dpr));
      const scrollPx = Math.round(viewport.scrollTop * dpr);
      for (let winY = vpTopPx; winY < vpBottomPx; winY += 1) {
        const sheetRow = scrollPx + (winY - vpTopPx);
        const rByte = (sheetRow + 1) & 0xff;
        const gByte = ((sheetRow + 1) >> 8) & 0xff;
        const bByte = ((sheetRow + 1) >> 16) & 0xff;
        for (let x = sLeftPx; x < sRightPx; x += 1) {
          const off = (winY * bmpW + x) * 4;
          pixels[off] = rByte;
          pixels[off + 1] = gByte;
          pixels[off + 2] = bByte;
          pixels[off + 3] = 255;
        }
      }
    }
    return encodeFakePngPayload(bmpW, bmpH, pixels);
  };

  return {
    win,
    doc,
    body,
    keydownListeners,
    bitmaps,
    currentHost,
    renderFrame,
    dispatchKeyDown(key: string) {
      let defaultPrevented = false;
      let stopped = false;
      const event = {
        key,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      for (const fn of [...keydownListeners]) fn(event);
      return { defaultPrevented, stopped };
    },
  };
}

async function loadCapturePng(pngTilesOverrides: Record<string, unknown> = {}): Promise<CapturePngModule> {
  const pngTiles = await import("../src/desktop/pngTiles.ts");
  return mockedModule<CapturePngModule>(new URL("../src/desktop/capturePng.ts", import.meta.url), {
    "../view/messages.ts": {
      t: (key: string, values: Record<string, string> = {}) =>
        `${key}${Object.keys(values).length ? `:${JSON.stringify(values)}` : ""}`,
    },
    "./electronCapture.ts": {
      desktopCaptureBridge: {
        async captureViewportPng() {
          throw new Error("Default bridge should not be called when mock bridge is provided");
        },
      },
    },
    "./pngTiles.ts": { ...pngTiles, ...pngTilesOverrides },
  }, { AbortController, Blob, Uint8Array, ArrayBuffer });
}

test("captureNoteAsPng builds exact DOM, retries stale sentinel frames, stitches seamlessly, and cleans up", async () => {
  const { captureNoteAsPng } = await loadCapturePng();
  const harness = createFakeWindow({ name: "main", innerWidth: 1000, innerHeight: 536, devicePixelRatio: 1.25, sheetHeightCss: 900 });

  let disposed = 0;
  let capturedRequest: StaticExportRequest | null = null;
  let inspectedHost: FakeElement | null = null;
  let sawCapturingClass = false;

  const render: ExportApiV1["render"] = (request): StaticExportHandle => {
    capturedRequest = request;
    inspectedHost = harness.currentHost();
    return {
      ready: Promise.resolve(),
      dispose() {
        disposed += 1;
      },
    };
  };

  let captureCalls = 0;
  const bridge: DesktopCaptureBridge = {
    async captureViewportPng() {
      captureCalls += 1;
      sawCapturingClass = harness.currentHost()?.classList.contains("vml-png-host--capturing") ?? false;
      // Return two stale/mismatched sentinel frames on the first tile, then match.
      if (captureCalls <= 2) {
        return harness.renderFrame([20, 20, 20]);
      }
      return harness.renderFrame();
    },
  };

  const parts: PngCapturePart[] = [];
  const result = await captureNoteAsPng(
    {
      source: "# Note",
      sourcePath: "Note.md",
      cssClasses: ["custom-a", "custom-b  custom-c"],
      dir: "rtl",
      win: harness.win,
    },
    render,
    (part) => {
      parts.push(part);
    },
    bridge,
  );

  assert.equal(result.partCount, 1);
  assert.equal(parts.length, 1);
  assert.equal(disposed, 1);
  assert.equal(sawCapturingClass, true);
  assert.ok(captureCalls >= 4, "expected 2 stale retries + 2 verified tiles");
  assert.equal(harness.currentHost(), null, "host overlay removed on completion");
  assert.equal(harness.keydownListeners.size, 0, "keydown listener cleaned up");
  assert.ok(harness.bitmaps.every((b) => b.closed), "every tile bitmap was closed");

  // Verify request contract & exact DOM structure.
  assert.equal(capturedRequest!.mode, "continuous");
  assert.equal(capturedRequest!.waitForVideoFrames, true);
  assert.equal(capturedRequest!.renderWebEmbeds, true);
  const sheet = inspectedHost!.findByClass("vml-png-sheet");
  assert.ok(sheet?.classList.contains("markdown-rendered"));
  assert.ok(sheet?.classList.contains("markdown-preview-view"));
  assert.ok(sheet?.classList.contains("custom-a"));
  assert.ok(sheet?.classList.contains("custom-b"));
  assert.ok(sheet?.classList.contains("custom-c"));
  assert.equal(sheet?.getAttribute("dir"), "rtl");
  assert.equal(inspectedHost!.cssProps["--vml-png-sheet-width"], "800px");
  assert.equal(inspectedHost!.cssProps["--vml-png-sheet-pad-x"], "32px");
  assert.equal(inspectedHost!.cssProps["--vml-png-sheet-pad-y"], "32px");
  assert.equal(inspectedHost!.findByClass("vml-png-sentinel")?.getAttribute("aria-hidden"), "true");

  // Verify stitched output matches synthetic row encoding at 1.25x with zero seams.
  const decoded = decodeFakePngPayload(parts[0].data);
  assert.equal(decoded.width, Math.round(800 * 1.25));
  assert.equal(decoded.height, Math.round(900 * 1.25));
  for (let row = 0; row < decoded.height; row += 1) {
    const off = (row * decoded.width + 10) * 4;
    const actual = decoded.pixels[off] | (decoded.pixels[off + 1] << 8) | (decoded.pixels[off + 2] << 16);
    assert.equal(actual, row + 1, `seam or shift at row ${row}`);
  }
});

test("pop-out window falls back cleanly to main window when sentinel fails or webContents is missing", async () => {
  const { captureNoteAsPng } = await loadCapturePng();

  for (const mode of ["null-bridge", "wrong-sentinel"] as const) {
    const popout = createFakeWindow({ name: "popout", sheetHeightCss: 400 });
    const main = createFakeWindow({ name: "main", sheetHeightCss: 400 });
    const disposedWindows: string[] = [];

    const render: ExportApiV1["render"] = (): StaticExportHandle => {
      const target = popout.currentHost() ? "popout" : "main";
      return {
        ready: Promise.resolve(),
        dispose() {
          disposedWindows.push(target);
        },
      };
    };

    const bridge: DesktopCaptureBridge = {
      async captureViewportPng(win) {
        if (win === popout.win) {
          return mode === "null-bridge" ? null : popout.renderFrame([40, 40, 40]);
        }
        return main.renderFrame();
      },
    };

    const parts: PngCapturePart[] = [];
    const res = await captureNoteAsPng(
      { source: "Hello", sourcePath: "Note.md", win: popout.win, fallbackWin: main.win },
      render,
      (part) => {
        parts.push(part);
      },
      bridge,
    );

    assert.equal(res.partCount, 1);
    assert.equal(parts.length, 1);
    assert.deepEqual(disposedWindows, ["popout", "main"], `both handles disposed in ${mode}`);
    assert.equal(popout.currentHost(), null, `popout cleaned up in ${mode}`);
    assert.equal(main.currentHost(), null, `main cleaned up in ${mode}`);
  }

  // Persistent sentinel mismatch on main window (no fallback) rejects without saving any part.
  const main = createFakeWindow({ name: "main", sheetHeightCss: 400 });
  let disposed = 0;
  let savedParts = 0;
  await assert.rejects(
    () => captureNoteAsPng(
      { source: "Hello", sourcePath: "Note.md", win: main.win },
      () => ({ ready: Promise.resolve(), dispose() { disposed += 1; } }),
      () => { savedParts += 1; },
      { captureViewportPng: async () => main.renderFrame([40, 40, 40]) },
    ),
    /sentinel/i,
  );
  assert.equal(disposed, 1);
  assert.equal(savedParts, 0);
  assert.equal(main.currentHost(), null);
});

test("cancel button, Escape key, external AbortSignal, and render/onPart errors always dispose and remove overlay", async () => {
  const { captureNoteAsPng, isAbortError } = await loadCapturePng();

  // 1. Cancel button click while rendering.
  {
    const harness = createFakeWindow({ name: "main" });
    let disposed = 0;
    const render: ExportApiV1["render"] = (req) => ({
      ready: new Promise<void>((_resolve, reject) => {
        req.signal?.addEventListener("abort", () => {
          const reason: unknown = req.signal?.reason;
          const err = reason instanceof Error ? reason : new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
        queueMicrotask(() => {
          harness.currentHost()?.findByClass("vml-png-cancel")?.dispatch("click");
        });
      }),
      dispose() {
        disposed += 1;
      },
    });
    await assert.rejects(
      () => captureNoteAsPng({ source: "x", sourcePath: "a.md", win: harness.win }, render, () => {}),
      (err) => isAbortError(err),
    );
    assert.equal(disposed, 1);
    assert.equal(harness.currentHost(), null);
    assert.equal(harness.keydownListeners.size, 0);
  }

  // 2. Escape key during capture.
  {
    const harness = createFakeWindow({ name: "main", sheetHeightCss: 900 });
    let disposed = 0;
    let keyResult: { defaultPrevented: boolean; stopped: boolean } | null = null;
    const render: ExportApiV1["render"] = () => ({
      ready: Promise.resolve(),
      dispose() {
        disposed += 1;
      },
    });
    const bridge: DesktopCaptureBridge = {
      async captureViewportPng() {
        keyResult = harness.dispatchKeyDown("Escape");
        return harness.renderFrame();
      },
    };
    await assert.rejects(
      () => captureNoteAsPng({ source: "x", sourcePath: "a.md", win: harness.win }, render, () => {}, bridge),
      (err) => isAbortError(err),
    );
    assert.deepEqual(keyResult, { defaultPrevented: true, stopped: true });
    assert.equal(disposed, 1);
    assert.equal(harness.currentHost(), null);
  }

  // 3. External AbortSignal already aborted or aborted mid-flight (never falls back to main).
  {
    const popout = createFakeWindow({ name: "popout" });
    const main = createFakeWindow({ name: "main" });
    const ac = new AbortController();
    let disposed = 0;
    let renders = 0;
    const render: ExportApiV1["render"] = (req) => {
      renders += 1;
      return {
        ready: new Promise<void>((_resolve, reject) => {
          req.signal?.addEventListener("abort", () => {
            const reason: unknown = req.signal?.reason;
            const err = reason instanceof Error ? reason : new Error("aborted");
            if (err.name !== "AbortError") err.name = "AbortError";
            reject(err);
          });
          queueMicrotask(() => ac.abort());
        }),
        dispose() {
          disposed += 1;
        },
      };
    };
    await assert.rejects(
      () => captureNoteAsPng({ source: "x", sourcePath: "a.md", win: popout.win, fallbackWin: main.win, signal: ac.signal }, render, () => {}),
      (err) => isAbortError(err),
    );
    assert.equal(renders, 1, "must not fall back to main window on user abort");
    assert.equal(disposed, 1);
    assert.equal(popout.currentHost(), null);
    assert.equal(main.currentHost(), null);
  }

  // 4. Render failure & onPart failure both call dispose() and remove host.
  {
    const harness = createFakeWindow({ name: "main", sheetHeightCss: 300 });
    let disposed = 0;
    const render: ExportApiV1["render"] = () => ({
      ready: Promise.reject(new Error("boom-render")),
      dispose() {
        disposed += 1;
      },
    });
    await assert.rejects(
      () => captureNoteAsPng({ source: "x", sourcePath: "a.md", win: harness.win }, render, () => {}),
      /boom-render/,
    );
    assert.equal(disposed, 1);
    assert.equal(harness.currentHost(), null);
  }
  {
    const harness = createFakeWindow({ name: "main", sheetHeightCss: 300 });
    let disposed = 0;
    const render: ExportApiV1["render"] = () => ({
      ready: Promise.resolve(),
      dispose() {
        disposed += 1;
      },
    });
    const bridge: DesktopCaptureBridge = {
      async captureViewportPng() {
        return harness.renderFrame();
      },
    };
    await assert.rejects(
      () => captureNoteAsPng({ source: "x", sourcePath: "a.md", win: harness.win }, render, () => {
        throw new Error("boom-save");
      }, bridge),
      /boom-save/,
    );
    assert.equal(disposed, 1);
    assert.equal(harness.currentHost(), null);
  }
});

test("electronCapture enforces strict mobile isolation and resolves @electron/remote lazily on desktop", async () => {
  const pngTiles = await import("../src/desktop/pngTiles.ts");
  // Non-desktop: must reject without ever touching win.require.
  let mobileRequireCalls = 0;
  const mobileMod = await mockedModule<ElectronCaptureModule>(
    new URL("../src/desktop/electronCapture.ts", import.meta.url),
    { obsidian: { Platform: { isDesktopApp: false } }, "./pngTiles.ts": pngTiles },
  );
  const mobileWin = {
    require() {
      mobileRequireCalls += 1;
      throw new Error("require must never be invoked on mobile");
    },
  } as unknown as Window;

  await assert.rejects(() => mobileMod.captureViewportPng(mobileWin), /desktop app/i);
  assert.deepEqual(
    JSON.parse(JSON.stringify(await mobileMod.pickSavePngPath(mobileWin, "Note.png", "Export as PNG"))),
    { status: "unavailable" },
  );
  await assert.rejects(
    () => mobileMod.allocateExternalPartPaths(mobileWin, "C:\\Note.png", 2),
    /desktop app/i,
  );
  await assert.rejects(
    () => mobileMod.writeExternalPngFile(mobileWin, "C:\\Note.png", new Uint8Array([1])),
    /desktop app/i,
  );
  assert.equal(mobileRequireCalls, 0);

  // Desktop: lazily requires @electron/remote and fs/promises only on demand.
  const requestedIds: string[] = [];
  const fakePng = new Uint8Array([137, 80, 78, 71]);
  const existingExternal = new Set<string>(["C:\\Out\\Note-002.png"]);
  const writtenFiles: Array<{ path: string; bytes: number[]; flag?: string }> = [];
  let dialogReply: { canceled: boolean; filePath?: string } = { canceled: false, filePath: "C:\\Out\\Note" };
  let capturedDialogOptions: unknown = null;
  const desktopWin = {
    require(id: string) {
      requestedIds.push(id);
      if (id === "@electron/remote") {
        return {
          getCurrentWebContents: () => ({
            capturePage: async () => ({ toPNG: () => fakePng }),
          }),
          dialog: {
            showSaveDialog: async (_owner: unknown, opts?: unknown) => {
              capturedDialogOptions = opts ?? _owner;
              return dialogReply;
            },
          },
        };
      }
      if (id === "fs/promises") {
        return {
          access: async (path: string) => {
            if (!existingExternal.has(path)) {
              throw new Error("ENOENT");
            }
          },
          writeFile: async (path: string, data: Uint8Array, opts?: { flag?: string }) => {
            writtenFiles.push({ path, bytes: [...data], flag: opts?.flag });
          },
        };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
  } as unknown as Window;

  const desktopMod = await mockedModule<ElectronCaptureModule>(
    new URL("../src/desktop/electronCapture.ts", import.meta.url),
    { obsidian: { Platform: { isDesktopApp: true } }, "./pngTiles.ts": pngTiles },
    { window: desktopWin, Uint8Array, ArrayBuffer },
  );
  assert.deepEqual(requestedIds, [], "must not require @electron/remote or fs/promises at module load time");

  const bytes = await desktopMod.captureViewportPng(desktopWin);
  assert.deepEqual(requestedIds, ["@electron/remote"]);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [137, 80, 78, 71]);

  const selected = await desktopMod.pickSavePngPath(desktopWin, "Note", "Export as PNG", "C:\\Exports");
  assert.deepEqual(JSON.parse(JSON.stringify(selected)), { status: "selected", filePath: "C:\\Out\\Note.png" });
  assert.deepEqual(JSON.parse(JSON.stringify(capturedDialogOptions)), {
    title: "Export as PNG",
    defaultPath: "C:\\Exports\\Note.png",
    filters: [{ name: "PNG", extensions: ["png"] }],
  });

  dialogReply = { canceled: true };
  const canceled = await desktopMod.pickSavePngPath(desktopWin, "Note.png", "Export as PNG");
  assert.deepEqual(JSON.parse(JSON.stringify(canceled)), { status: "canceled" });

  // Single-part honors OS-confirmed path; multi-part avoids colliding sibling Note-002.png.
  assert.deepEqual(
    JSON.parse(JSON.stringify(await desktopMod.allocateExternalPartPaths(desktopWin, "C:\\Out\\Note.png", 1))),
    ["C:\\Out\\Note.png"],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await desktopMod.allocateExternalPartPaths(desktopWin, "C:\\Out\\Note.png", 2))),
    ["C:\\Out\\Note 2-001.png", "C:\\Out\\Note 2-002.png"],
  );

  await desktopMod.writeExternalPngFile(desktopWin, "C:\\Out\\Note.png", new Uint8Array([1, 2, 3]));
  await desktopMod.writeExternalPngFile(desktopWin, "C:\\Out\\Note 2-001.png", new Uint8Array([4, 5]), true);
  assert.deepEqual(writtenFiles, [
    { path: "C:\\Out\\Note.png", bytes: [1, 2, 3], flag: undefined },
    { path: "C:\\Out\\Note 2-001.png", bytes: [4, 5], flag: "wx" },
  ]);
});

test("electronCapture deduplicates pop-out webContents by numeric ID, skips hidden windows, and accounts for zoom factor", async () => {
  const pngTiles = await import("../src/desktop/pngTiles.ts");
  const mainPng = new Uint8Array([1, 1, 1]);
  const hiddenPng = new Uint8Array([2, 2, 2]);
  const wrongSizePng = new Uint8Array([3, 3, 3]);
  const targetPng = new Uint8Array([4, 4, 4]);

  const makeMainWc = () => ({ id: 1, capturePage: async () => ({ isEmpty: () => false, toPNG: () => mainPng }) });
  const hiddenWin = {
    isDestroyed: () => false,
    isVisible: () => false,
    getTitle: () => "Popout",
    getContentBounds: () => ({ width: 1000, height: 800 }),
    webContents: { id: 2, getZoomFactor: () => 1.25, capturePage: async () => ({ isEmpty: () => false, toPNG: () => hiddenPng }) },
  };
  const wrongSizeWin = {
    isDestroyed: () => false,
    isVisible: () => true,
    getTitle: () => "Popout",
    getContentBounds: () => ({ width: 1000, height: 800 }),
    webContents: { id: 3, getZoomFactor: () => 1.0, capturePage: async () => ({ isEmpty: () => false, toPNG: () => wrongSizePng }) },
  };
  const zoomedPopoutWin = {
    isDestroyed: () => false,
    isVisible: () => true,
    getTitle: () => "Popout",
    getContentBounds: () => ({ width: 1000, height: 800 }),
    webContents: { id: 4, getZoomFactor: () => 1.25, capturePage: async () => ({ isEmpty: () => false, toPNG: () => targetPng }) },
  };

  const mainWin = {
    require() {
      return {
        // Fresh object per call simulates `@electron/remote` IPC proxy inequality.
        getCurrentWebContents: () => makeMainWc(),
        BrowserWindow: {
          getAllWindows: () => [
            { isDestroyed: () => false, isVisible: () => true, getTitle: () => "Main", webContents: makeMainWc() },
            hiddenWin,
            wrongSizeWin,
            zoomedPopoutWin,
          ],
        },
      };
    },
  } as unknown as Window;

  const popoutWin = {
    innerWidth: 800, // 1000 DIP / 1.25 zoom
    innerHeight: 640, // 800 DIP / 1.25 zoom
    document: { title: "Popout", hasFocus: () => false },
    require() {
      return {
        // Distinct proxy object whose numeric ID still matches main (id=1): must NOT short-circuit!
        getCurrentWebContents: () => makeMainWc(),
      };
    },
  } as unknown as Window;

  const desktopMod = await mockedModule<ElectronCaptureModule>(
    new URL("../src/desktop/electronCapture.ts", import.meta.url),
    { obsidian: { Platform: { isDesktopApp: true } }, "./pngTiles.ts": pngTiles },
    { window: mainWin, Uint8Array, ArrayBuffer },
  );

  const bytes = await desktopMod.captureViewportPng(popoutWin);
  assert.ok(bytes);
  assert.deepEqual([...bytes], [4, 4, 4]);

  // Empty NativeImage (isEmpty() === true) yields a 0-byte buffer for retry/fallback handling.
  const emptyWin = {
    require() {
      return {
        getCurrentWebContents: () => ({
          id: 9,
          capturePage: async () => ({ isEmpty: () => true, toPNG: () => new Uint8Array([9, 9]) }),
        }),
      };
    },
  } as unknown as Window;
  const emptyMod = await mockedModule<ElectronCaptureModule>(
    new URL("../src/desktop/electronCapture.ts", import.meta.url),
    { obsidian: { Platform: { isDesktopApp: true } }, "./pngTiles.ts": pngTiles },
    { window: emptyWin, Uint8Array, ArrayBuffer },
  );
  const emptyBytes = await emptyMod.captureViewportPng(emptyWin);
  assert.equal(emptyBytes?.byteLength, 0);
});

test("captureNoteAsPng retries empty/undecodable frames, falls back on persistent empty pop-out, and blocks stray scroll", async () => {
  const { captureNoteAsPng } = await loadCapturePng();

  // 1. Transient 0-byte frame + undecodable bytes + 0x0 bitmap retry cleanly and succeed; doc fallback canvas works.
  {
    const harness = createFakeWindow({ name: "main", sheetHeightCss: 400, omitWinCreateEl: true });
    let attempt = 0;
    let wheelPrevented = false;
    let touchPrevented = false;
    const bridge: DesktopCaptureBridge = {
      async captureViewportPng() {
        attempt += 1;
        if (attempt === 1) {
          const viewport = harness.currentHost()?.findByClass("vml-png-viewport");
          viewport?.dispatch("wheel", { preventDefault() { wheelPrevented = true; } });
          viewport?.dispatch("touchmove", { preventDefault() { touchPrevented = true; } });
          return new Uint8Array(new ArrayBuffer(0));
        }
        if (attempt === 2) {
          return new Uint8Array([1, 2, 3]); // < 8 bytes -> decodePngBitmap throws
        }
        if (attempt === 3) {
          return encodeFakePngPayload(0, 0, new Uint8Array(0)); // 0x0 bitmap
        }
        return harness.renderFrame();
      },
    };
    const parts: PngCapturePart[] = [];
    const res = await captureNoteAsPng(
      { source: "# ok", sourcePath: "ok.md", win: harness.win },
      () => ({ ready: Promise.resolve(), dispose() {} }),
      (part) => { parts.push(part); },
      bridge,
    );
    assert.equal(res.partCount, 1);
    assert.equal(parts.length, 1);
    assert.equal(attempt, 4);
    assert.equal(wheelPrevented, true, "wheel scroll blocked on viewport during capture");
    assert.equal(touchPrevented, true, "touchmove scroll blocked on viewport during capture");
    assert.equal(harness.currentHost(), null);
  }

  // 2. Persistent 0-byte frames on pop-out fall back cleanly to main window.
  {
    const popout = createFakeWindow({ name: "popout", sheetHeightCss: 350 });
    const main = createFakeWindow({ name: "main", sheetHeightCss: 350 });
    const parts: PngCapturePart[] = [];
    const res = await captureNoteAsPng(
      { source: "# ok", sourcePath: "ok.md", win: popout.win, fallbackWin: main.win },
      () => ({ ready: Promise.resolve(), dispose() {} }),
      (part) => { parts.push(part); },
      {
        async captureViewportPng(win) {
          return win === popout.win ? new Uint8Array(new ArrayBuffer(0)) : main.renderFrame();
        },
      },
    );
    assert.equal(res.partCount, 1);
    assert.equal(parts.length, 1);
    assert.equal(popout.currentHost(), null);
    assert.equal(main.currentHost(), null);
  }
});

test("captureNoteAsPng rejects mid-capture geometry drift and premature scroll stalls, and streams multi-part PNGs seamlessly", async () => {
  const pngTiles = await import("../src/desktop/pngTiles.ts");

  // 1. Mid-capture window resize / bitmap drift aborts instead of producing shifted rows.
  {
    const { captureNoteAsPng } = await loadCapturePng();
    const harness = createFakeWindow({ name: "main", innerWidth: 1000, innerHeight: 536, devicePixelRatio: 1, sheetHeightCss: 900 });
    let tile = 0;
    let disposed = 0;
    let savedParts = 0;
    await assert.rejects(
      () => captureNoteAsPng(
        { source: "# drift", sourcePath: "drift.md", win: harness.win },
        () => ({ ready: Promise.resolve(), dispose() { disposed += 1; } }),
        () => { savedParts += 1; },
        {
          async captureViewportPng() {
            tile += 1;
            if (tile === 1) return harness.renderFrame();
            // Simulate window resize mid-capture: narrower bitmap with valid sentinel.
            const host = harness.currentHost();
            const rgb = parseRgbCss(host?.cssProps["--vml-png-sentinel-color"]);
            const shrunkW = 900;
            const shrunkH = 536;
            const px = new Uint8Array(shrunkW * shrunkH * 4);
            for (let y = 6; y < 30; y += 1) {
              for (let x = 500; x < 700; x += 1) {
                const off = (y * shrunkW + x) * 4;
                px[off] = rgb[0];
                px[off + 1] = rgb[1];
                px[off + 2] = rgb[2];
                px[off + 3] = 255;
              }
            }
            return encodeFakePngPayload(shrunkW, shrunkH, px);
          },
        },
      ),
      /geometry changed/i,
    );
    assert.equal(disposed, 1);
    assert.equal(savedParts, 0);
    assert.equal(harness.currentHost(), null);
  }

  // 2. Premature scroll stall (cannotAdvance at scrollTop=0) rejects instead of emitting a truncated PNG.
  {
    const { captureNoteAsPng } = await loadCapturePng();
    const harness = createFakeWindow({ name: "main", innerWidth: 1000, innerHeight: 536, devicePixelRatio: 1, sheetHeightCss: 1100, freezeScrollTop: true });
    let disposed = 0;
    let savedParts = 0;
    await assert.rejects(
      () => captureNoteAsPng(
        { source: "# stall", sourcePath: "stall.md", win: harness.win },
        () => ({ ready: Promise.resolve(), dispose() { disposed += 1; } }),
        () => { savedParts += 1; },
        { async captureViewportPng() { return harness.renderFrame(); } },
      ),
      /stopped before capturing the full note height/i,
    );
    assert.equal(disposed, 1);
    assert.equal(savedParts, 0);
    assert.equal(harness.currentHost(), null);
  }

  // 3. Multi-part streaming splits tall sheets into contiguous parts with zero lost or duplicated rows.
  {
    const { captureNoteAsPng } = await loadCapturePng({
      planPngParts: (totalHeightPx: number, widthPx: number) => pngTiles.planPngParts(totalHeightPx, widthPx, 450, 1_000_000),
    });
    const harness = createFakeWindow({ name: "main", innerWidth: 1000, innerHeight: 536, devicePixelRatio: 1.25, sheetHeightCss: 900 });
    const parts: PngCapturePart[] = [];
    const res = await captureNoteAsPng(
      { source: "# tall", sourcePath: "tall.md", win: harness.win },
      () => ({ ready: Promise.resolve(), dispose() {} }),
      (part) => { parts.push(part); },
      { async captureViewportPng() { return harness.renderFrame(); } },
    );
    // 900 * 1.25 = 1125px -> 3 parts: 450, 450, 225.
    assert.equal(res.partCount, 3);
    assert.equal(parts.length, 3);
    assert.deepEqual(parts.map((p) => ({ index: p.index, total: p.total, heightPx: p.heightPx })), [
      { index: 0, total: 3, heightPx: 450 },
      { index: 1, total: 3, heightPx: 450 },
      { index: 2, total: 3, heightPx: 225 },
    ]);
    let globalRow = 0;
    for (const part of parts) {
      const decoded = decodeFakePngPayload(part.data);
      assert.equal(decoded.height, part.heightPx);
      for (let r = 0; r < decoded.height; r += 1) {
        const off = (r * decoded.width + 10) * 4;
        const actual = decoded.pixels[off] | (decoded.pixels[off + 1] << 8) | (decoded.pixels[off + 2] << 16);
        assert.equal(actual, globalRow + 1, `multi-part seam at global row ${globalRow}`);
        globalRow += 1;
      }
    }
    assert.equal(globalRow, 1125);
  }
});

test("captureNoteAsPng tolerates fractional-DPI bottom scroll clamping and trims final part cleanly, while rejecting real truncation", async () => {
  const pngTiles = await import("../src/desktop/pngTiles.ts");

  // 1. Reproduces 1.875x DPI Chromium bottom scrollTop clamping (1.6 CSS px = 3 native px short across 2 parts).
  {
    const { captureNoteAsPng } = await loadCapturePng({
      planPngParts: (totalHeightPx: number, widthPx: number) => pngTiles.planPngParts(totalHeightPx, widthPx, 900, 2_000_000),
    });
    const harness = createFakeWindow({
      name: "main",
      innerWidth: 1000,
      innerHeight: 536,
      devicePixelRatio: 1.875,
      sheetHeightCss: 900,
      maxScrollShortfallCss: 1.6,
    });
    const parts: PngCapturePart[] = [];
    const res = await captureNoteAsPng(
      { source: "# frac", sourcePath: "frac.md", win: harness.win },
      () => ({ ready: Promise.resolve(), dispose() {} }),
      (part) => { parts.push(part); },
      { async captureViewportPng() { return harness.renderFrame(); } },
    );
    // 900 * 1.875 = 1688px planned (parts: 900, 788); 4px clamped -> 1684px emitted (parts: 900, 784 trimmed cleanly).
    assert.equal(res.partCount, 2);
    assert.equal(parts.length, 2);
    assert.equal(parts[0].heightPx, 900);
    assert.equal(parts[1].heightPx, 784);
    let globalRow = 0;
    for (const part of parts) {
      const decoded = decodeFakePngPayload(part.data);
      assert.equal(decoded.height, part.heightPx);
      for (let r = 0; r < decoded.height; r += 1) {
        const off = (r * decoded.width + 10) * 4;
        const actual = decoded.pixels[off] | (decoded.pixels[off + 1] << 8) | (decoded.pixels[off + 2] << 16);
        assert.equal(actual, globalRow + 1, `clamped-bottom seam at global row ${globalRow}`);
        globalRow += 1;
      }
    }
    assert.equal(globalRow, 1684);
    assert.equal(harness.currentHost(), null);
  }

  // 2. Real truncation well beyond 3 CSS px tolerance still throws instead of silently saving incomplete content.
  {
    const { captureNoteAsPng } = await loadCapturePng();
    const harness = createFakeWindow({
      name: "main",
      innerWidth: 1000,
      innerHeight: 536,
      devicePixelRatio: 1.875,
      sheetHeightCss: 900,
      maxScrollShortfallCss: 40,
    });
    await assert.rejects(
      () => captureNoteAsPng(
        { source: "# truncated", sourcePath: "truncated.md", win: harness.win },
        () => ({ ready: Promise.resolve(), dispose() {} }),
        () => {},
        { async captureViewportPng() { return harness.renderFrame(); } },
      ),
      /stopped before capturing the full note height/i,
    );
    assert.equal(harness.currentHost(), null);
  }
});

test("captureNoteAsPng warms newly visible web iframes per tile once without repeating on already-warmed frames", async () => {
  const { captureNoteAsPng } = await loadCapturePng();
  const harness = createFakeWindow({ name: "main", innerWidth: 1000, innerHeight: 536, devicePixelRatio: 1, sheetHeightCss: 900 });
  const captureCalls: string[] = [];

  const render: ExportApiV1["render"] = (request): StaticExportHandle => {
    const sheet = request.container as unknown as FakeElement;
    const topFrame = sheet.createEl("iframe", { attr: { src: "https://top.example.org" } });
    const bottomFrame = sheet.createEl("iframe", { attr: { src: "https://bottom.example.org" } });
    topFrame.getBoundingClientRect = () => {
      const sheetTop = sheet.getBoundingClientRect().top;
      return { left: 100, top: sheetTop + 100, right: 400, bottom: sheetTop + 300, width: 300, height: 200 };
    };
    bottomFrame.getBoundingClientRect = () => {
      const sheetTop = sheet.getBoundingClientRect().top;
      return { left: 100, top: sheetTop + 650, right: 400, bottom: sheetTop + 850, width: 300, height: 200 };
    };
    return { ready: Promise.resolve(), dispose() {} };
  };

  const parts: PngCapturePart[] = [];
  const res = await captureNoteAsPng(
    { source: '<iframe src="https://top.example.org"></iframe>', sourcePath: "Web.md", win: harness.win },
    render,
    (part) => { parts.push(part); },
    {
      async captureViewportPng() {
        const host = harness.currentHost();
        captureCalls.push(host?.cssProps["--vml-png-sentinel-color"] ?? "");
        return harness.renderFrame();
      },
    },
  );

  assert.equal(res.partCount, 1);
  assert.equal(parts.length, 1);
  // 2 tiles + 1 warmup for topFrame (before tile 0) + 1 warmup for bottomFrame (before tile 1) = 4 captures.
  assert.equal(captureCalls.length, 4);
  assert.notEqual(captureCalls[0], captureCalls[1]);
  assert.equal(captureCalls[1], captureCalls[2]);
  assert.notEqual(captureCalls[2], captureCalls[3]);
  assert.equal(harness.currentHost(), null);
});
