import assert from "node:assert/strict";
import test from "node:test";

import * as format from "../src/format/v2.ts";
import * as edits from "../src/layout/edits.ts";
import * as geometry from "../src/layout/geometry.ts";
import * as model from "../src/layout/model.ts";
import * as rowGeometry from "../src/layout/rowGeometry.ts";
import * as textColumns from "../src/markdown/textColumns.ts";
import type { CopyImageSource } from "../src/view/imageCopy.ts";
import type { ViewerImage } from "../src/view/mediaViewer.ts";
import { mockedModule } from "./support/mockedModule.ts";

interface ImageCopyModule {
  copyEmbedText(item: model.LayoutItem, win?: unknown): Promise<boolean>;
  copyImageBitmap(app: unknown, source: CopyImageSource, win?: unknown): Promise<boolean>;
  detectImageMime(bytes: Uint8Array): string | null;
  hasNonNormalExifOrientation(bytes: Uint8Array): boolean;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const BMP_BYTES = new Uint8Array([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00, 0x00, 0x00]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"></svg>');
const CANVAS_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xca, 0xfe]);

function makeExifJpeg(orientation: number, endian: "MM" | "II", prependXmp = false): Uint8Array {
  const little = endian === "II";
  const u16 = (v: number): number[] => (little ? [v & 0xff, (v >> 8) & 0xff] : [(v >> 8) & 0xff, v & 0xff]);
  const u32 = (v: number): number[] => (little
    ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff]
    : [(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);

  const tiff = [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(0x002a),
    ...u32(8),
    ...u16(1), // 1 IFD0 entry
    ...u16(0x0112), // Orientation tag
    ...u16(3), // SHORT
    ...u32(1), // count 1
    ...u16(orientation),
    0x00,
    0x00,
    ...u32(0), // next IFD
  ];
  const app1Payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const app1Len = app1Payload.length + 2;
  const xmpPayload = [0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f, 0x2f, 0x78, 0x6d, 0x70, 0x00];
  const xmpSegment = prependXmp ? [0xff, 0xe1, ((xmpPayload.length + 2) >> 8) & 0xff, (xmpPayload.length + 2) & 0xff, ...xmpPayload] : [];
  return new Uint8Array([
    0xff, 0xd8,
    ...xmpSegment,
    0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...app1Payload,
    0xff, 0xda, 0x00, 0x02, 0xff, 0xd9,
  ]);
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out.buffer;
}

function createFakeCanvasDoc(options: {
  blobBytes?: Uint8Array | null;
  toBlobThrows?: boolean;
  onDraw?: (source: unknown, w: number, h: number) => void;
  imageSize?: { width: number; height: number };
  imageFails?: boolean;
  imageNeverLoads?: boolean;
  requireAnonymousCorsForAppUrls?: boolean;
} = {}) {
  const blobBytes = options.blobBytes === undefined ? CANVAS_PNG_BYTES : options.blobBytes;
  const drawn: Array<{ source: unknown; width: number; height: number }> = [];
  const createdImages: Array<{ src: string; crossOrigin: string | null }> = [];
  const doc = {
    createElement(tag: string) {
      if (tag === "canvas") {
        let tainted = Boolean(options.toBlobThrows);
        return {
          width: 0,
          height: 0,
          getContext(kind: string) {
            if (kind !== "2d") return null;
            return {
              drawImage(source: unknown, _x: number, _y: number, width: number, height: number) {
                drawn.push({ source, width, height });
                const rec = source as { tainted?: boolean; src?: string; crossOrigin?: string | null };
                if (rec?.tainted) {
                  tainted = true;
                }
                if (options.requireAnonymousCorsForAppUrls && typeof rec?.src === "string" && rec.src.startsWith("app://") && rec.crossOrigin !== "anonymous") {
                  tainted = true;
                }
                options.onDraw?.(source, width, height);
              },
            };
          },
          toBlob(callback: (blob: Blob | null) => void, mime?: string) {
            if (tainted) {
              throw new Error("SecurityError: Tainted canvases may not be exported");
            }
            if (!blobBytes) {
              callback(null);
              return;
            }
            callback(new Blob([toArrayBuffer(blobBytes)], { type: mime ?? "image/png" }));
          },
          toDataURL() {
            if (tainted || !blobBytes) {
              throw new Error("SecurityError: Tainted canvases may not be exported");
            }
            return `data:image/png;base64,${toBase64(blobBytes)}`;
          },
        };
      }
      if (tag === "img") {
        const img = {
          tagName: "IMG",
          complete: false,
          crossOrigin: null as string | null,
          naturalWidth: options.imageSize?.width ?? 40,
          naturalHeight: options.imageSize?.height ?? 30,
          width: options.imageSize?.width ?? 40,
          height: options.imageSize?.height ?? 30,
          onload: null as (() => void) | null,
          onerror: null as (() => void) | null,
          _src: "",
          get src() {
            return this._src;
          },
          set src(value: string) {
            this._src = value;
            createdImages.push({ src: value, crossOrigin: this.crossOrigin });
            if (options.imageNeverLoads) {
              return;
            }
            queueMicrotask(() => {
              if (options.imageFails) {
                this.onerror?.();
              } else {
                this.complete = true;
                this.onload?.();
              }
            });
          },
        };
        return img;
      }
      throw new Error(`Unexpected element tag: ${tag}`);
    },
  };
  return { doc, drawn, createdImages };
}

async function loadImageCopy(options: {
  isDesktopApp: boolean;
  requestUrl?: (param: { url: string }) => Promise<{ status: number; headers: Record<string, string>; arrayBuffer: ArrayBuffer }>;
}) {
  const notices: string[] = [];
  const mod = await mockedModule<ImageCopyModule>(
    new URL("../src/view/imageCopy.ts", import.meta.url),
    {
      obsidian: {
        Notice: class {
          constructor(message: string) {
            notices.push(message);
          }
        },
        Platform: { isDesktopApp: options.isDesktopApp },
        requestUrl: options.requestUrl ?? (async () => {
          throw new Error("requestUrl not mocked");
        }),
      },
      "./messages.ts": { t: (key: string) => key },
    },
    {
      Blob,
      btoa,
      atob,
      Uint8Array,
      ArrayBuffer,
      setTimeout,
      clearTimeout,
      AbortController,
    },
  );
  return { mod, notices };
}

function makeItem(kind: format.MediaKind, raw: string, target = "sample.png"): model.LayoutItem {
  return {
    embed: {
      raw,
      syntax: kind === "mermaid" ? "mermaid" : kind === "web" ? "iframe" : "wiki",
      target,
      alt: "",
      kind,
      nativeWidth: null,
      line: 1,
      from: 0,
      to: raw.length,
    },
    weight: null,
    height: null,
    caption: null,
    captionScale: null,
  };
}

test("detectImageMime identifies common image headers and SVG payloads", async () => {
  const { mod } = await loadImageCopy({ isDesktopApp: true });
  assert.equal(mod.detectImageMime(PNG_BYTES), "image/png");
  assert.equal(mod.detectImageMime(JPEG_BYTES), "image/jpeg");
  assert.equal(mod.detectImageMime(WEBP_BYTES), "image/webp");
  assert.equal(mod.detectImageMime(SVG_BYTES), "image/svg+xml");
  assert.equal(
    mod.detectImageMime(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('<?xml version="1.0"?><svg></svg>')])),
    "image/svg+xml",
  );
  assert.equal(
    mod.detectImageMime(new TextEncoder().encode('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg></svg>')),
    "image/svg+xml",
  );
  assert.equal(mod.detectImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), "image/gif");
  assert.equal(mod.detectImageMime(BMP_BYTES), "image/bmp");
  assert.equal(
    mod.detectImageMime(new Uint8Array([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66])),
    "image/avif",
  );
  assert.equal(mod.detectImageMime(new Uint8Array([0x01, 0x02, 0x03])), null);
});

test("hasNonNormalExifOrientation detects rotated MM/II EXIF JPEGs and ignores normal or truncated data", async () => {
  const { mod } = await loadImageCopy({ isDesktopApp: true });
  assert.equal(mod.hasNonNormalExifOrientation(makeExifJpeg(6, "MM")), true);
  assert.equal(mod.hasNonNormalExifOrientation(makeExifJpeg(8, "II")), true);
  assert.equal(mod.hasNonNormalExifOrientation(makeExifJpeg(6, "MM", true)), true);
  assert.equal(mod.hasNonNormalExifOrientation(makeExifJpeg(1, "MM")), false);
  assert.equal(mod.hasNonNormalExifOrientation(makeExifJpeg(1, "II")), false);
  assert.equal(mod.hasNonNormalExifOrientation(JPEG_BYTES), false);
  assert.equal(mod.hasNonNormalExifOrientation(PNG_BYTES), false);
  // Truncated APP1 must never throw
  assert.equal(mod.hasNonNormalExifOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x45, 0x78])), false);
});

test("desktop vault PNG writes directly via Electron nativeImage.createFromBuffer with win.Buffer", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const writtenImages: unknown[] = [];
  let bufferFromCalled = false;
  const electron = {
    clipboard: {
      writeImage(img: unknown) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        return { kind: "fromBuffer", bytes: Array.from(buf), isEmpty: () => false };
      },
      createFromDataURL() {
        throw new Error("Should not fall back to data URL when createFromBuffer succeeds");
      },
    },
  };
  const win = {
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: {
      from(input: Uint8Array) {
        bufferFromCalled = true;
        return new Uint8Array(input);
      },
    },
  };
  const file = { path: "img/photo.png", extension: "png" };
  const app = { vault: { readBinary: async (f: unknown) => (assert.equal(f, file), toArrayBuffer(PNG_BYTES)) } };

  const ok = await mod.copyImageBitmap(app, { file: file as never, url: "app://vault/img/photo.png" }, win);
  assert.equal(ok, true);
  assert.equal(bufferFromCalled, true);
  assert.equal(writtenImages.length, 1);
  assert.deepEqual(writtenImages[0], { kind: "fromBuffer", bytes: Array.from(PNG_BYTES), isEmpty: (writtenImages[0] as { isEmpty: () => boolean }).isEmpty });
  assert.deepEqual(notices, ["copiedImage"]);
});

test("desktop vault JPEG falls back to nativeImage.createFromDataURL when win.Buffer is unavailable", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const writtenImages: Array<{ dataUrl?: string }> = [];
  const electron = {
    clipboard: {
      writeImage(img: { dataUrl?: string }) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer() {
        throw new TypeError("Expected Buffer instance");
      },
      createFromDataURL(dataUrl: string) {
        return { dataUrl, isEmpty: () => false };
      },
    },
  };
  const win = {
    require: (id: string) => (id === "electron" ? electron : null),
    btoa,
  };
  const file = { path: "img/photo.jpg", extension: "jpg" };
  const app = { vault: { readBinary: async () => toArrayBuffer(JPEG_BYTES) } };

  const ok = await mod.copyImageBitmap(app, { file: file as never, url: "app://vault/img/photo.jpg" }, win);
  assert.equal(ok, true);
  assert.equal(writtenImages.length, 1);
  assert.equal(writtenImages[0]?.dataUrl, `data:image/jpeg;base64,${toBase64(JPEG_BYTES)}`);
  assert.deepEqual(notices, ["copiedImage"]);
});

test("desktop EXIF-rotated JPEG routes through browser decode/canvas PNG while Orientation=1 stays direct nativeImage", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const { doc, drawn } = createFakeCanvasDoc();
  const rawCalls: Uint8Array[] = [];
  const writtenImages: Array<{ bytes: number[] }> = [];
  const rotatedJpeg = makeExifJpeg(6, "MM");
  const normalJpeg = makeExifJpeg(1, "II");
  let bitmapClosed = false;
  const fakeBitmap = {
    width: 100,
    height: 200,
    close() {
      bitmapClosed = true;
    },
  };
  const electron = {
    clipboard: {
      writeImage(img: { bytes: number[] }) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        rawCalls.push(new Uint8Array(buf));
        return { bytes: Array.from(buf), isEmpty: () => false };
      },
    },
  };
  const win = {
    document: doc,
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
    createImageBitmap: async () => fakeBitmap,
  };

  // Orientation=6: must NOT pass raw JPEG directly to nativeImage; must decode via createImageBitmap -> canvas PNG
  const rotatedOk = await mod.copyImageBitmap(
    { vault: { readBinary: async () => toArrayBuffer(rotatedJpeg) } },
    { file: { path: "portrait.jpg", extension: "jpg" } as never, url: "app://hash/portrait.jpg" },
    win,
  );
  assert.equal(rotatedOk, true);
  assert.equal(bitmapClosed, true);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0]?.source, fakeBitmap);
  assert.equal(rawCalls.length, 1);
  assert.deepEqual(Array.from(rawCalls[0] ?? []), Array.from(CANVAS_PNG_BYTES));
  assert.deepEqual(writtenImages[0]?.bytes, Array.from(CANVAS_PNG_BYTES));

  // Orientation=1: uses direct nativeImage.createFromBuffer without canvas decode
  const normalOk = await mod.copyImageBitmap(
    { vault: { readBinary: async () => toArrayBuffer(normalJpeg) } },
    { file: { path: "landscape.jpg", extension: "jpg" } as never, url: "app://hash/landscape.jpg" },
    win,
  );
  assert.equal(normalOk, true);
  assert.equal(drawn.length, 1);
  assert.deepEqual(writtenImages[1]?.bytes, Array.from(normalJpeg));
  assert.deepEqual(notices, ["copiedImage", "copiedImage"]);
});

test("desktop BMP skips wasted nativeImage/dataURL round-trip and converts via canvas PNG", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const { doc } = createFakeCanvasDoc();
  let dataUrlCalled = false;
  const nativeCalls: number[][] = [];
  const electron = {
    clipboard: { writeImage() {} },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        nativeCalls.push(Array.from(buf));
        return { isEmpty: () => false };
      },
      createFromDataURL() {
        dataUrlCalled = true;
        return { isEmpty: () => true };
      },
    },
  };
  const win = {
    document: doc,
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
    createImageBitmap: async () => ({ width: 20, height: 20, close() {} }),
  };

  const ok = await mod.copyImageBitmap(
    { vault: { readBinary: async () => toArrayBuffer(BMP_BYTES) } },
    { file: { path: "icon.bmp", extension: "bmp" } as never, url: "app://hash/icon.bmp" },
    win,
  );
  assert.equal(ok, true);
  assert.equal(dataUrlCalled, false);
  // Only called once — with the converted PNG bytes, never raw BMP bytes
  assert.deepEqual(nativeCalls, [Array.from(CANVAS_PNG_BYTES)]);
  assert.deepEqual(notices, ["copiedImage"]);
});

test("desktop vault WebP decodes from rawBytes before touching a tainted rendered imgEl", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const { doc, drawn } = createFakeCanvasDoc();
  const writtenImages: Array<{ bytes: number[] }> = [];
  const fakeBitmap = { width: 320, height: 180, close() {} };
  const electron = {
    clipboard: {
      writeImage(img: { bytes: number[] }) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        const isPng = buf[0] === 0x89 && buf[1] === 0x50;
        return { bytes: Array.from(buf), isEmpty: () => !isPng };
      },
    },
  };
  const win = {
    document: doc,
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
    createImageBitmap: async () => fakeBitmap,
  };
  // Rendered vault <img> from app://<vault-hash>/... has no crossOrigin and would taint canvas.
  const taintedImgEl = { complete: true, naturalWidth: 320, naturalHeight: 180, tainted: true };
  const file = { path: "pic.webp", extension: "webp" };
  const app = { vault: { readBinary: async () => toArrayBuffer(WEBP_BYTES) } };

  const ok = await mod.copyImageBitmap(app, { file: file as never, url: "app://vault-hash/pic.webp", imgEl: taintedImgEl as never }, win);
  assert.equal(ok, true);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0]?.source, fakeBitmap);
  assert.deepEqual(writtenImages[0]?.bytes, Array.from(CANVAS_PNG_BYTES));
  assert.deepEqual(notices, ["copiedImage"]);
});

test("desktop vault SVG without preloaded imgEl decodes via Blob URL and revokes object URL", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const { doc, drawn } = createFakeCanvasDoc({ imageSize: { width: 64, height: 48 } });
  const writtenImages: Array<{ bytes: number[] }> = [];
  const revoked: string[] = [];
  let createImageBitmapCalled = false;
  const electron = {
    clipboard: {
      writeImage(img: { bytes: number[] }) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        const isPng = buf[0] === 0x89 && buf[1] === 0x50;
        return { bytes: Array.from(buf), isEmpty: () => !isPng };
      },
    },
  };
  const win = {
    document: doc,
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
    createImageBitmap: async () => {
      createImageBitmapCalled = true;
      throw new Error("Should skip createImageBitmap for SVG");
    },
    URL: {
      createObjectURL: () => "blob:svg-1",
      revokeObjectURL: (u: string) => {
        revoked.push(u);
      },
    },
  };
  const file = { path: "diagram.svg", extension: "svg" };
  const app = { vault: { readBinary: async () => toArrayBuffer(SVG_BYTES) } };

  const ok = await mod.copyImageBitmap(app, { file: file as never, url: "app://vault/diagram.svg", imgEl: null }, win);
  assert.equal(ok, true);
  assert.equal(createImageBitmapCalled, false);
  assert.equal(drawn.length, 1);
  assert.deepEqual(revoked, ["blob:svg-1"]);
  assert.deepEqual(writtenImages[0]?.bytes, Array.from(CANVAS_PNG_BYTES));
  assert.deepEqual(notices, ["copiedImage"]);
});

test("desktop remote https image uses requestUrl to bypass CORS taint and converts WebP via createImageBitmap", async () => {
  const requestedUrls: string[] = [];
  const { mod, notices } = await loadImageCopy({
    isDesktopApp: true,
    requestUrl: async ({ url }) => {
      requestedUrls.push(url);
      return { status: 200, headers: { "Content-Type": "image/webp" }, arrayBuffer: toArrayBuffer(WEBP_BYTES) };
    },
  });
  const { doc, drawn } = createFakeCanvasDoc();
  let bitmapClosed = false;
  const fakeBitmap = {
    width: 120,
    height: 80,
    close() {
      bitmapClosed = true;
    },
  };
  const writtenImages: Array<{ bytes: number[] }> = [];
  const electron = {
    clipboard: {
      writeImage(img: { bytes: number[] }) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        const isPng = buf[0] === 0x89 && buf[1] === 0x50;
        return { bytes: Array.from(buf), isEmpty: () => !isPng };
      },
    },
  };
  // Even when a rendered remote imgEl is passed, remote HTTP(S) must NEVER draw it directly (CORS-tainted).
  const taintedImgEl = { complete: true, naturalWidth: 120, naturalHeight: 80, tainted: true };
  const win = {
    document: doc,
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
    createImageBitmap: async (blob: Blob) => {
      assert.equal(blob.type, "image/webp");
      return fakeBitmap;
    },
  };

  const ok = await mod.copyImageBitmap(
    { vault: { readBinary: async () => { throw new Error("Must not read vault for remote URL"); } } },
    { file: null, url: "https://example.com/pic.webp", imgEl: taintedImgEl as never },
    win,
  );
  assert.equal(ok, true);
  assert.deepEqual(requestedUrls, ["https://example.com/pic.webp"]);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0]?.source, fakeBitmap);
  assert.equal(bitmapClosed, true);
  assert.deepEqual(writtenImages[0]?.bytes, Array.from(CANVAS_PNG_BYTES));
  assert.deepEqual(notices, ["copiedImage"]);
});

test("desktop out-of-vault app://<hash> URL bypasses tainted imgEl via win.fetch and crossOrigin='anonymous' fallback", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: true });
  const writtenImages: Array<{ bytes: number[] }> = [];
  const electron = {
    clipboard: {
      writeImage(img: { bytes: number[] }) {
        writtenImages.push(img);
      },
    },
    nativeImage: {
      createFromBuffer(buf: Uint8Array) {
        return { bytes: Array.from(buf), isEmpty: () => false };
      },
    },
  };
  const taintedImgEl = { complete: true, naturalWidth: 200, naturalHeight: 100, src: "app://a1b2c3/C:/photos/local.png", tainted: true };

  // Path A: win.fetch reads raw bytes cleanly without touching tainted imgEl
  const fetchedUrls: string[] = [];
  const winWithFetch = {
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
    fetch: async (url: string) => {
      fetchedUrls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => toArrayBuffer(PNG_BYTES),
      };
    },
  };
  const fetchOk = await mod.copyImageBitmap(
    { vault: {} },
    { file: null, url: "app://a1b2c3/C:/photos/local.png", imgEl: taintedImgEl as never },
    winWithFetch,
  );
  assert.equal(fetchOk, true);
  assert.deepEqual(fetchedUrls, ["app://a1b2c3/C:/photos/local.png"]);
  assert.deepEqual(writtenImages[0]?.bytes, Array.from(PNG_BYTES));

  // Path B: without win.fetch, loadImage sets crossOrigin="anonymous" before src so canvas export stays untainted
  const { doc, createdImages } = createFakeCanvasDoc({ requireAnonymousCorsForAppUrls: true });
  const winWithoutFetch = {
    document: doc,
    require: (id: string) => (id === "electron" ? electron : null),
    Buffer: { from: (input: Uint8Array) => new Uint8Array(input) },
  };
  const corsOk = await mod.copyImageBitmap(
    { vault: {} },
    { file: null, url: "app://a1b2c3/C:/photos/local.png", imgEl: taintedImgEl as never },
    winWithoutFetch,
  );
  assert.equal(corsOk, true);
  assert.equal(createdImages.length, 1);
  assert.equal(createdImages[0]?.crossOrigin, "anonymous");
  assert.deepEqual(writtenImages[1]?.bytes, Array.from(CANVAS_PNG_BYTES));
  assert.deepEqual(notices, ["copiedImage", "copiedImage"]);
});

test("remote requestUrl enforces 2xx status and bounded timeout without hanging or unhandled rejections", async () => {
  // Non-2xx status (e.g. 304) fails cleanly
  const non2xx = await loadImageCopy({
    isDesktopApp: true,
    requestUrl: async () => ({ status: 304, headers: {}, arrayBuffer: toArrayBuffer(PNG_BYTES) }),
  });
  const desktopWin = {
    require: () => ({
      clipboard: { writeImage() {} },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
    }),
  };
  assert.equal(
    await non2xx.mod.copyImageBitmap({ vault: {} }, { file: null, url: "https://example.com/cached.png" }, desktopWin),
    false,
  );
  assert.deepEqual(non2xx.notices, ["copyImageFailed"]);

  // Hung requestUrl triggers timeout via win.setTimeout and fails cleanly
  let rejectHung!: (err: Error) => void;
  const hung = await loadImageCopy({
    isDesktopApp: true,
    requestUrl: () => new Promise((_resolve, reject) => {
      rejectHung = reject;
    }),
  });
  const scheduled: Array<() => void> = [];
  const timeoutWin = {
    require: () => ({
      clipboard: { writeImage() {} },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
    }),
    setTimeout(fn: () => void) {
      scheduled.push(fn);
      return scheduled.length;
    },
    clearTimeout() {},
  };
  const task = hung.mod.copyImageBitmap({ vault: {} }, { file: null, url: "https://example.com/slow.png" }, timeoutWin);
  assert.equal(scheduled.length, 1);
  scheduled[0]?.();
  assert.equal(await task, false);
  // Late rejection after timeout must NOT cause unhandledrejection
  rejectHung(new Error("late network error"));
  assert.deepEqual(hung.notices, ["copyImageFailed"]);
});

test("mobile fallback passes Promise<Blob> synchronously to ClipboardItem before async read resolves", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: false });
  let requireCalled = false;
  let resolveBinary!: (buf: ArrayBuffer) => void;
  const binaryPending = new Promise<ArrayBuffer>((resolve) => {
    resolveBinary = resolve;
  });

  const events: string[] = [];
  const capturedPromises: Array<Blob | Promise<Blob>> = [];
  let clipboardWriteDone = false;

  class FakeClipboardItem {
    readonly items: Record<string, Blob | Promise<Blob>>;
    constructor(items: Record<string, Blob | Promise<Blob>>) {
      events.push("ClipboardItem");
      this.items = items;
      capturedPromises.push(items["image/png"]);
    }
  }

  const win = {
    require: () => {
      requireCalled = true;
      return null;
    },
    ClipboardItem: FakeClipboardItem,
    navigator: {
      clipboard: {
        write: async (items: FakeClipboardItem[]) => {
          events.push("clipboard.write");
          assert.equal(items.length, 1);
          const blob = await items[0].items["image/png"];
          assert.equal(blob.type, "image/png");
          assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), PNG_BYTES);
          clipboardWriteDone = true;
        },
      },
    },
  };

  const file = { path: "pic.png", extension: "png" };
  const app = {
    vault: {
      readBinary: () => {
        events.push("readBinary");
        return binaryPending;
      },
    },
  };

  const copyTask = mod.copyImageBitmap(app, { file: file as never, url: "capacitor://localhost/pic.png" }, win);
  // Before readBinary resolves, ClipboardItem AND navigator.clipboard.write must already have been called synchronously.
  assert.deepEqual(events, ["readBinary", "ClipboardItem", "clipboard.write"]);
  assert.equal(typeof (capturedPromises[0] as PromiseLike<Blob> | undefined)?.then, "function");
  assert.equal(clipboardWriteDone, false);

  resolveBinary(toArrayBuffer(PNG_BYTES));
  const ok = await copyTask;
  assert.equal(ok, true);
  assert.equal(clipboardWriteDone, true);
  assert.equal(requireCalled, false);
  assert.deepEqual(notices, ["copiedImage"]);
});

test("copyImageBitmap never throws and reports copyImageFailed Notice on desktop and mobile failures", async () => {
  // Desktop network failure
  const desktop = await loadImageCopy({
    isDesktopApp: true,
    requestUrl: async () => {
      throw new Error("Network down");
    },
  });
  const desktopWin = {
    require: () => ({
      clipboard: { writeImage() {} },
      nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
    }),
  };
  assert.equal(
    await desktop.mod.copyImageBitmap({ vault: {} }, { file: null, url: "https://example.com/fail.png" }, desktopWin),
    false,
  );
  assert.deepEqual(desktop.notices, ["copyImageFailed"]);

  // Mobile clipboard write denied + rejecting inner Promise<Blob> without unhandled rejection
  const mobile = await loadImageCopy({
    isDesktopApp: false,
    requestUrl: async () => {
      throw new Error("403 forbidden");
    },
  });
  class FakeClipboardItem {
    readonly items: Record<string, Blob | Promise<Blob>>;
    constructor(items: Record<string, Blob | Promise<Blob>>) {
      this.items = items;
    }
  }
  const mobileWin = {
    ClipboardItem: FakeClipboardItem,
    navigator: {
      clipboard: {
        write: async () => {
          throw new Error("NotAllowedError");
        },
      },
    },
  };
  assert.equal(
    await mobile.mod.copyImageBitmap({ vault: {} }, { file: null, url: "https://example.com/denied.png" }, mobileWin),
    false,
  );
  assert.deepEqual(mobile.notices, ["copyImageFailed"]);

  // Mobile missing ClipboardItem
  const unsupported = await loadImageCopy({ isDesktopApp: false });
  assert.equal(
    await unsupported.mod.copyImageBitmap({ vault: {} }, { file: null, url: "https://example.com/a.png" }, { navigator: {} }),
    false,
  );
  assert.deepEqual(unsupported.notices, ["copyImageFailed"]);
});

test("copyEmbedText copies item.embed.raw for all layout item kinds and handles failures cleanly", async () => {
  const { mod, notices } = await loadImageCopy({ isDesktopApp: false });
  const copied: string[] = [];
  const win = {
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    },
  };

  const cases: Array<[format.MediaKind, string]> = [
    ["image", "![[photo.png|300]]"],
    ["video", "![[clip.mp4]]"],
    ["mermaid", "```mermaid\ngraph LR\n  A --> B\n```"],
    ["excalidraw", "![[sketch.excalidraw#^group=1]]"],
    ["pdf", "![[paper.pdf#page=2&rect=10,20,300,200]]"],
    ["web", '<iframe src="https://example.com" width="600" height="400"></iframe>'],
  ];

  for (const [kind, raw] of cases) {
    assert.equal(await mod.copyEmbedText(makeItem(kind, raw), win), true);
  }
  assert.deepEqual(copied, cases.map(([, raw]) => raw));
  assert.deepEqual(notices, cases.map(() => "copiedEmbed"));

  // Graceful failure when clipboard writeText rejects on non-desktop
  const failingWin = {
    navigator: {
      clipboard: {
        writeText: async () => {
          throw new Error("Denied");
        },
      },
    },
  };
  assert.equal(await mod.copyEmbedText(makeItem("image", "![[a.png]]"), failingWin), false);

  // Desktop fallback to Electron clipboard.writeText when navigator.clipboard.writeText rejects
  const desktop = await loadImageCopy({ isDesktopApp: true });
  const electronText: string[] = [];
  const desktopFallbackWin = {
    navigator: {
      clipboard: {
        writeText: async () => {
          throw new Error("Document is not focused");
        },
      },
    },
    require: (id: string) => (id === "electron" ? { clipboard: { writeText: (text: string) => { electronText.push(text); } } } : null),
  };
  assert.equal(await desktop.mod.copyEmbedText(makeItem("image", "![[fallback.png]]"), desktopFallbackWin), true);
  assert.deepEqual(electronText, ["![[fallback.png]]"]);
  assert.deepEqual(desktop.notices, ["copiedEmbed"]);
});

test("mobile fallback converts remote https WebP to PNG Blob via requestUrl inside ClipboardItem Promise", async () => {
  const { mod, notices } = await loadImageCopy({
    isDesktopApp: false,
    requestUrl: async () => ({
      status: 200,
      headers: { "content-type": "image/webp" },
      arrayBuffer: toArrayBuffer(WEBP_BYTES),
    }),
  });
  const { doc } = createFakeCanvasDoc();
  let bitmapClosed = false;
  class FakeClipboardItem {
    readonly items: Record<string, Blob | Promise<Blob>>;
    constructor(items: Record<string, Blob | Promise<Blob>>) {
      this.items = items;
    }
  }
  let writtenBytes: Uint8Array | null = null;
  const win = {
    document: doc,
    ClipboardItem: FakeClipboardItem,
    createImageBitmap: async () => ({
      width: 64,
      height: 64,
      close() {
        bitmapClosed = true;
      },
    }),
    navigator: {
      clipboard: {
        write: async (items: FakeClipboardItem[]) => {
          const blob = await items[0].items["image/png"];
          assert.equal(blob.type, "image/png");
          writtenBytes = new Uint8Array(await blob.arrayBuffer());
        },
      },
    },
  };

  const ok = await mod.copyImageBitmap({ vault: {} }, { file: null, url: "https://cdn.example.com/photo.webp" }, win);
  assert.equal(ok, true);
  assert.equal(bitmapClosed, true);
  assert.deepEqual(writtenBytes, CANVAS_PNG_BYTES);
  assert.deepEqual(notices, ["copiedImage"]);
});

class MockDomNode {
  readonly classes = new Set<string>();
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  readonly children: MockDomNode[] = [];
  readonly dataset: Record<string, string> = {};
  tabIndex = -1;
  src = "";
  alt = "";
  complete = true;
  naturalWidth = 100;
  naturalHeight = 80;
  parentElement: MockDomNode | null = null;
  isContentEditable = false;
  readonly tagName: string;
  readonly ownerDocument: MockDomDocument;

  constructor(doc: MockDomDocument, tag: string, cls?: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    if (cls) {
      for (const name of cls.split(/\s+/).filter(Boolean)) {
        this.classes.add(name);
      }
    }
  }

  addClass(...names: string[]): void {
    for (const name of names) this.classes.add(name);
  }

  removeClass(...names: string[]): void {
    for (const name of names) this.classes.delete(name);
  }

  toggleClass(name: string, on: boolean): void {
    if (on) this.classes.add(name);
    else this.classes.delete(name);
  }

  hasClass(name: string): boolean {
    return this.classes.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[key] = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setCssProps(): void {}
  setText(): void {}
  focus(): void {}
  empty(): void {
    this.children.length = 0;
  }

  getBoundingClientRect() {
    return { left: 10, top: 20, right: 210, bottom: 120, width: 200, height: 100 };
  }

  private appendChild(tag: string, options?: { cls?: string; attr?: Record<string, string> }): MockDomNode {
    const child = new MockDomNode(this.ownerDocument, tag, options?.cls);
    child.parentElement = this;
    for (const [k, v] of Object.entries(options?.attr ?? {})) {
      child.setAttribute(k, v);
    }
    this.children.push(child);
    return child;
  }

  createEl(tag: string, options?: { cls?: string; attr?: Record<string, string> }): MockDomNode {
    return this.appendChild(tag, options);
  }

  createDiv(options?: { cls?: string; attr?: Record<string, string> }): MockDomNode {
    return this.appendChild("div", options);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): { prevented: boolean; stopped: boolean } {
    let prevented = false;
    let stopped = false;
    const payload = {
      ...event,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    for (const listener of this.listeners.get(type) ?? []) {
      listener(payload);
    }
    return { prevented, stopped };
  }

  private matchesSingle(part: string): boolean {
    const trimmed = part.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith(".")) {
      return this.classes.has(trimmed.slice(1));
    }
    if (trimmed === "[contenteditable]") {
      return this.attrs.has("contenteditable");
    }
    if (trimmed === "[contenteditable]:not([contenteditable='false'])") {
      return this.attrs.has("contenteditable") && this.attrs.get("contenteditable") !== "false";
    }
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selector: string): MockDomNode | null {
    const parts = selector.split(",");
    const matches = (node: MockDomNode): boolean => parts.some((part) => node.matchesSingle(part));
    if (matches(this)) return this;
    let cur: MockDomNode | null = this.parentElement;
    while (cur) {
      if (matches(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MockDomNode[] {
    const cls = selector.startsWith(".") ? selector.slice(1) : selector;
    const out: MockDomNode[] = [];
    const visit = (node: MockDomNode): void => {
      for (const child of node.children) {
        if (child.classes.has(cls)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): MockDomNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class MockDomDocument {
  selection: { isCollapsed: boolean } | null = { isCollapsed: true };
  readonly defaultView: Record<string, unknown> = { label: "mock-win" };
  readonly body: MockDomNode;
  constructor() {
    this.body = new MockDomNode(this, "body");
  }
  getSelection() {
    return this.selection;
  }
}

interface FakeMenuEntry {
  title: string;
  icon: string;
  section: string;
  handler: (() => void) | null;
}

class FakeMenu {
  static last: FakeMenu | null = null;
  readonly items: FakeMenuEntry[] = [];
  shown = false;

  constructor() {
    FakeMenu.last = this;
  }

  addItem(cb: (entry: {
    setTitle(t: string): unknown;
    setIcon(i: string): unknown;
    setSection(s: string): unknown;
    setChecked(v: boolean): unknown;
    onClick(fn: () => void): unknown;
  }) => void): this {
    const entry: FakeMenuEntry = { title: "", icon: "", section: "", handler: null };
    const api = {
      setTitle(t: string) {
        entry.title = t;
        return api;
      },
      setIcon(i: string) {
        entry.icon = i;
        return api;
      },
      setSection(s: string) {
        entry.section = s;
        return api;
      },
      setChecked() {
        return api;
      },
      onClick(fn: () => void) {
        entry.handler = fn;
        return api;
      },
    };
    cb(api);
    this.items.push(entry);
    return this;
  }

  showAtMouseEvent(): void {
    this.shown = true;
  }

  showAtPosition(): void {
    this.shown = true;
  }
}

test("interactions menu exposes vml-copy before vml-move/file-menu, and Ctrl/Cmd+C respects text selection", async () => {
  const copiedEmbeds: Array<{ raw: string; win: unknown }> = [];
  const copiedImages: Array<{ source: CopyImageSource; win: unknown }> = [];
  const viewerCalls: Array<{ images: ViewerImage[]; index: number }> = [];
  const fileMenuTriggers: string[] = [];

  class FakeFile {
    readonly path: string;
    readonly extension: string;
    constructor(path: string, extension = "png") {
      this.path = path;
      this.extension = extension;
    }
  }

  const fakeFile = new FakeFile("assets/hero.png");

  const interactions = await mockedModule<{
    attachInteractions(root: unknown, context: unknown): void;
  }>(
    new URL("../src/view/interactions.ts", import.meta.url),
    {
      obsidian: {
        Menu: FakeMenu,
        Notice: class {},
        TFile: FakeFile,
        setIcon() {},
      },
      "../format/v2.ts": format,
      "../layout/edits.ts": edits,
      "../layout/geometry.ts": geometry,
      "../layout/rowGeometry.ts": rowGeometry,
      "../layout/model.ts": model,
      "../layout/writeBack.ts": { writeBlockEdits: async () => ({ ok: true }) },
      "./captionModal.ts": { CaptionModal: class {} },
      "./dragGhost.ts": { createDragGhost: () => ({ move() {}, hide() {}, remove() {} }) },
      "./imageCopy.ts": {
        copyEmbedText: async (item: model.LayoutItem, win?: unknown) => {
          copiedEmbeds.push({ raw: item.embed.raw, win });
          return true;
        },
        copyImageBitmap: async (_app: unknown, source: CopyImageSource, win?: unknown) => {
          copiedImages.push({ source, win });
          return true;
        },
      },
      "./layoutView.ts": { applySizing() {}, defaultLayoutAlign: () => "left" },
      "./media.ts": {
        resolveMedia: (_app: unknown, embed: format.V2Embed) => (
          embed.target === "hero.png"
            ? { url: "app://vault/assets/hero.png", file: fakeFile }
            : embed.target === "clip.mp4"
              ? { url: "app://vault/clip.mp4", file: null }
              : null
        ),
      },
      "./mediaRefresh.ts": {
        liveMediaUrl: (url: string, filePath?: string | null) => (filePath ? `${url}?v=2` : url),
      },
      "./mediaViewer.ts": {
        MediaViewer: class {
          readonly images: ViewerImage[];
          readonly index: number;
          constructor(_app: unknown, images: ViewerImage[], index: number) {
            this.images = images;
            this.index = index;
          }
          open() {
            viewerCalls.push({ images: this.images, index: this.index });
          }
        },
      },
      "./messages.ts": { reportWriteError() {}, t: (key: string) => key },
      "./pointer.ts": { trackPointer() {} },
      "./textLayoutModal.ts": { TextLayoutModal: class {} },
      "../markdown/textColumns.ts": textColumns,
      "./windows.ts": { eventElement: (e: { target?: unknown }) => e.target ?? null },
      "./menuToggle.ts": { menuToggle: () => (fn: () => void) => fn() },
    },
    { window: { setTimeout } },
  );

  const lines = [
    '<!-- vml {"v":2} -->',
    "![[hero.png]] ![[clip.mp4]] ![[missing.png]]",
    "<!-- /vml -->",
  ];
  const block = format.findV2Blocks(lines)[0];
  assert.ok(block);
  const layout = model.modelFromBlock(block);

  const doc = new MockDomDocument();
  const root = new MockDomNode(doc, "div", "vml-layout");
  const rowEl = root.createDiv({ cls: "vml-row", attr: { "data-row": "0" } });
  const imgItemEl = rowEl.createDiv({ cls: "vml-item", attr: { "data-index": "0" } });
  const imgEl = imgItemEl.createEl("img", { cls: "vml-item__media" });
  const videoItemEl = rowEl.createDiv({ cls: "vml-item", attr: { "data-index": "1" } });
  videoItemEl.createEl("video", { cls: "vml-item__media" });
  const missingItemEl = rowEl.createDiv({ cls: "vml-item", attr: { "data-index": "2" } });
  missingItemEl.createDiv({ cls: "vml-item__missing" });

  const app = {
    workspace: {
      trigger(event: string) {
        fileMenuTriggers.push(event);
      },
    },
    vault: {},
  };

  interactions.attachInteractions(root, { app, sourcePath: "note.md", block, model: layout });

  const lastMenu = (): FakeMenu | null => FakeMenu.last;

  // 1. Image item menu: copyImage + copyEmbed in vml-copy before vml-move, and file-menu triggered
  FakeMenu.last = null;
  imgItemEl.dispatch("contextmenu", { clientX: 50, clientY: 60 });
  const imgMenu = lastMenu();
  assert.ok(imgMenu);
  const copyIdx = imgMenu.items.findIndex((i) => i.title === "copyImage");
  const embedIdx = imgMenu.items.findIndex((i) => i.title === "copyEmbed");
  const moveIdx = imgMenu.items.findIndex((i) => i.title === "moveOut");
  assert.ok(copyIdx >= 0 && embedIdx > copyIdx && moveIdx > embedIdx);
  assert.equal(imgMenu.items[copyIdx]?.section, "vml-copy");
  assert.equal(imgMenu.items[embedIdx]?.section, "vml-copy");
  assert.deepEqual(fileMenuTriggers, ["file-menu"]);

  imgMenu.items[copyIdx]?.handler?.();
  assert.equal(copiedImages.length, 1);
  assert.equal(copiedImages[0]?.source.file, fakeFile);
  assert.equal(copiedImages[0]?.source.url, "app://vault/assets/hero.png?v=2");
  assert.equal(copiedImages[0]?.source.imgEl, imgEl);
  assert.equal(copiedImages[0]?.win, doc.defaultView);

  imgMenu.items[embedIdx]?.handler?.();
  assert.equal(copiedEmbeds.length, 1);
  assert.equal(copiedEmbeds[0]?.raw, "![[hero.png]]");

  // 2. Non-image item menu: copyEmbed only (no copyImage)
  FakeMenu.last = null;
  videoItemEl.dispatch("contextmenu", { clientX: 80, clientY: 60 });
  const videoMenu = lastMenu();
  assert.ok(videoMenu);
  assert.equal(videoMenu.items.some((i) => i.title === "copyImage"), false);
  const videoEmbedEntry = videoMenu.items.find((i) => i.title === "copyEmbed");
  assert.ok(videoEmbedEntry);
  assert.equal(videoEmbedEntry.section, "vml-copy");
  videoEmbedEntry.handler?.();
  assert.equal(copiedEmbeds[1]?.raw, "![[clip.mp4]]");

  // 2b. Missing image item menu: copyEmbed only (omits copyImage when media cannot be resolved)
  FakeMenu.last = null;
  missingItemEl.dispatch("contextmenu", { clientX: 90, clientY: 60 });
  const missingMenu = lastMenu();
  assert.ok(missingMenu);
  assert.equal(missingMenu.items.some((i) => i.title === "copyImage"), false);
  assert.equal(missingMenu.items.some((i) => i.title === "copyEmbed"), true);

  // 3. Ctrl+C / Cmd+C with collapsed selection copies embed and prevents default
  doc.selection = { isCollapsed: true };
  const ctrlRes = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  assert.equal(ctrlRes.prevented, true);
  assert.equal(ctrlRes.stopped, true);
  assert.equal(copiedEmbeds.length, 3);
  assert.equal(copiedEmbeds[2]?.raw, "![[hero.png]]");

  const metaRes = videoItemEl.dispatch("keydown", { key: "C", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false });
  assert.equal(metaRes.prevented, true);
  assert.equal(metaRes.stopped, true);
  assert.equal(copiedEmbeds.length, 4);
  assert.equal(copiedEmbeds[3]?.raw, "![[clip.mp4]]");

  // 4. Ctrl+C with non-collapsed selection (e.g. selected caption text) must NOT intercept
  doc.selection = { isCollapsed: false };
  const selectedRes = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  assert.equal(selectedRes.prevented, false);
  assert.equal(selectedRes.stopped, false);
  assert.equal(copiedEmbeds.length, 4);

  // 5. Ctrl+Shift+C must NOT intercept
  doc.selection = { isCollapsed: true };
  const shiftRes = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true });
  assert.equal(shiftRes.prevented, false);
  assert.equal(copiedEmbeds.length, 4);

  // 5b. Key repeat must NOT intercept
  const repeatRes = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, repeat: true });
  assert.equal(repeatRes.prevented, false);
  assert.equal(copiedEmbeds.length, 4);

  // 5c. Active drag/resize states must NOT intercept
  root.addClass("vml-layout--dragging");
  assert.equal(imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true }).prevented, false);
  root.removeClass("vml-layout--dragging");

  root.addClass("vml-layout--resizing");
  assert.equal(imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true }).prevented, false);
  root.removeClass("vml-layout--resizing");

  doc.body.addClass("vml-is-dragging");
  assert.equal(imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true }).prevented, false);
  doc.body.removeClass("vml-is-dragging");
  doc.body.addClass("vml-pointer-tracking");
  assert.equal(imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true }).prevented, false);
  doc.body.removeClass("vml-pointer-tracking");
  assert.equal(copiedEmbeds.length, 4);

  // 5d. Editable targets and iframes inside .vml-item must NOT be hijacked even when document selection is collapsed
  const inputTarget = imgItemEl.createEl("input");
  const textareaTarget = imgItemEl.createEl("textarea");
  const iframeTarget = imgItemEl.createEl("iframe");
  const ceDiv = imgItemEl.createDiv({ attr: { contenteditable: "true" } });
  const ceChild = ceDiv.createDiv();
  const isCeTarget = imgItemEl.createDiv();
  isCeTarget.isContentEditable = true;
  for (const target of [inputTarget, textareaTarget, iframeTarget, ceChild, isCeTarget]) {
    const res = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, target });
    assert.equal(res.prevented, false);
  }
  assert.equal(copiedEmbeds.length, 4);

  // Non-editable [contenteditable="false"] target still allows embed copy,
  // even when mounted inside a Live Preview .cm-content[contenteditable="true"] ancestor.
  const cmContent = doc.body.createDiv({ cls: "cm-content", attr: { contenteditable: "true" } });
  const lpWidget = cmContent.createDiv({ cls: "vml-live-preview", attr: { contenteditable: "false" } });
  root.parentElement = lpWidget;
  const livePreviewRes = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, target: imgItemEl });
  assert.equal(livePreviewRes.prevented, true);
  assert.equal(copiedEmbeds.length, 5);

  const nonEditableDiv = imgItemEl.createDiv({ attr: { contenteditable: "false" } });
  const nonEditableRes = imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, target: nonEditableDiv });
  assert.equal(nonEditableRes.prevented, true);
  assert.equal(copiedEmbeds.length, 6);

  // Editable descendant inside the non-editable Live Preview widget still blocks embed copy
  const ceInLp = ceDiv.createDiv();
  assert.equal(imgItemEl.dispatch("keydown", { key: "c", ctrlKey: true, target: ceInLp }).prevented, false);
  assert.equal(copiedEmbeds.length, 6);

  // 6. Double-click passes resolved file to MediaViewer
  imgItemEl.dispatch("dblclick", { target: imgEl });
  assert.equal(viewerCalls.length, 1);
  assert.equal(viewerCalls[0]?.index, 0);
  assert.equal(viewerCalls[0]?.images[0]?.file, fakeFile);
  assert.equal(viewerCalls[0]?.images[0]?.url, "app://vault/assets/hero.png");
});

test("MediaViewer renders accessible copy button and handles click, Enter/Space, and Mod+C scope binding", async () => {
  const copied: Array<{ source: CopyImageSource; win: unknown }> = [];
  const icons = new Map<unknown, string>();
  const doc = new MockDomDocument();

  interface ScopeBinding {
    modifiers: string[] | null;
    key: string | null;
    handler: (event?: { repeat?: boolean }) => boolean | undefined;
  }

  class FakeModal {
    readonly app: unknown;
    readonly modalEl = new MockDomNode(doc, "div", "modal");
    readonly containerEl = new MockDomNode(doc, "div", "modal-container");
    readonly contentEl = new MockDomNode(doc, "div", "modal-content");
    readonly scopeBindings: ScopeBinding[] = [];
    closed = false;
    readonly scope = {
      register: (modifiers: string[] | null, key: string | null, handler: (event?: { repeat?: boolean }) => boolean | undefined) => {
        this.scopeBindings.push({ modifiers, key, handler });
        return {};
      },
    };
    constructor(app: unknown) {
      this.app = app;
    }
    close(): void {
      this.closed = true;
    }
  }

  const revisions = new Map<string, string>();
  const tracking = new Map<string, MockDomNode>();
  const { MediaViewer } = await mockedModule<{
    MediaViewer: new (app: unknown, images: ViewerImage[], index: number) => FakeModal & { onOpen(): void; onClose(): void };
  }>(
    new URL("../src/view/mediaViewer.ts", import.meta.url),
    {
      obsidian: {
        Modal: FakeModal,
        setIcon(el: unknown, name: string) {
          icons.set(el, name);
        },
      },
      "./imageCopy.ts": {
        copyImageBitmap: async (_app: unknown, source: CopyImageSource, win?: unknown) => {
          copied.push({ source, win });
          return true;
        },
      },
      "./mediaRefresh.ts": {
        liveMediaUrl: (url: string, path: string) => url + (revisions.get(path) ?? ""),
        trackLiveMedia(path: string, element: MockDomNode) {
          tracking.set(path, element);
          return () => tracking.delete(path);
        },
      },
      "./messages.ts": { t: (key: string) => key },
      "./pointer.ts": { trackPointer() {} },
    },
  );

  const fileA = { path: "a.png", extension: "png" };
  const fileB = { path: "b.jpg", extension: "jpg" };
  const viewer = new MediaViewer(
    { vault: { getResourcePath: (file: { path: string }) => `app://vault/${file.path}` } },
    [
      { url: "app://vault/a.png", alt: "A", file: fileA as never },
      { url: "app://vault/b.jpg", alt: "B", file: fileB as never },
    ],
    0,
  );
  viewer.onOpen();

  const copyBtn = viewer.contentEl.querySelector(".vml-viewer__copy");
  const imgEl = viewer.contentEl.querySelector(".vml-viewer__image");
  assert.ok(copyBtn);
  assert.ok(imgEl);
  assert.equal(icons.get(copyBtn), "copy");
  assert.equal(copyBtn.getAttribute("aria-label"), "copyImage");
  assert.equal(copyBtn.getAttribute("title"), "copyImage");
  assert.equal(copyBtn.getAttribute("role"), "button");
  assert.equal(copyBtn.getAttribute("tabindex"), "0");

  // Click copy button copies image 0 without closing viewer
  const clickRes = copyBtn.dispatch("click");
  assert.equal(clickRes.stopped, true);
  assert.equal(viewer.closed, false);
  assert.equal(copied.length, 1);
  assert.equal(copied[0]?.source.file, fileA);
  assert.equal(copied[0]?.source.url, "app://vault/a.png");
  assert.equal(copied[0]?.source.imgEl, imgEl);
  assert.equal(copied[0]?.win, doc.defaultView);

  // Navigate to image 1 via ArrowRight, then trigger Mod+C
  const rightBinding = viewer.scopeBindings.find((b) => b.key === "ArrowRight");
  const copyBinding = viewer.scopeBindings.find((b) => b.modifiers?.includes("Mod") && b.key === "c");
  assert.ok(rightBinding);
  assert.ok(copyBinding);

  rightBinding.handler();
  doc.selection = { isCollapsed: true };
  assert.equal(copyBinding.handler(), false);
  assert.equal(copied.length, 2);
  assert.equal(copied[1]?.source.file, fileB);
  assert.equal(copied[1]?.source.url, "app://vault/b.jpg");

  // Non-collapsed selection lets native copy proceed
  doc.selection = { isCollapsed: false };
  assert.equal(copyBinding.handler(), undefined);
  assert.equal(copied.length, 2);

  // Key repeat is swallowed without duplicating copy
  doc.selection = { isCollapsed: true };
  assert.equal(copyBinding.handler({ repeat: true }), false);
  assert.equal(copied.length, 2);

  // Keyboard Enter on copy button copies current image
  const enterRes = copyBtn.dispatch("keydown", { key: "Enter" });
  assert.equal(enterRes.prevented, true);
  assert.equal(enterRes.stopped, true);
  assert.equal(copied.length, 3);
  assert.equal(copied[2]?.source.file, fileB);

  assert.deepEqual([...tracking.keys()], [fileB.path]);
  revisions.set(fileA.path, "?vml-rev=10");
  rightBinding.handler();
  assert.deepEqual([...tracking.keys()], [fileA.path]);
  assert.equal(imgEl.src, "app://vault/a.png?vml-rev=10");
  viewer.onClose();
  assert.equal(tracking.size, 0);
});
