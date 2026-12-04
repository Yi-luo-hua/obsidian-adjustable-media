import { Notice, Platform, requestUrl, type App, type TFile } from "obsidian";

import type { LayoutItem } from "../layout/model.ts";
import { t } from "./messages.ts";

/**
 * Direct image bitmap and embed-source copy helpers for layout items and MediaViewer.
 *
 * Uses lazy desktop-only Electron clipboard access (`win.require("electron")`) with zero static
 * `electron` or Node imports so mobile builds stay cleanly browser-only, and passes a
 * `Promise<Blob>` directly into `ClipboardItem` on mobile/WebKit to preserve user activation.
 */

export interface CopyImageSource {
  file?: TFile | null;
  url: string;
  imgEl?: HTMLImageElement | null;
}

interface ElectronNativeImageInstance {
  isEmpty(): boolean;
}

interface ElectronNativeImageModule {
  createFromBuffer?(buffer: Uint8Array): ElectronNativeImageInstance;
  createFromDataURL?(dataURL: string): ElectronNativeImageInstance;
}

interface ElectronClipboardModule {
  writeImage?(image: ElectronNativeImageInstance): void;
  writeText?(text: string): void;
}

interface ElectronModule {
  clipboard?: ElectronClipboardModule;
  nativeImage?: ElectronNativeImageModule;
}

interface ElectronClipboardBridge {
  clipboard: {
    writeImage(image: ElectronNativeImageInstance): void;
    writeText?(text: string): void;
  };
  nativeImage: ElectronNativeImageModule;
}

interface BufferConstructorLike {
  from(input: ArrayBuffer | Uint8Array): Uint8Array;
}

interface ClipboardItemConstructorLike {
  new (items: Record<string, Blob | Promise<Blob>>): ClipboardItem;
}

interface HostDocumentLike {
  createElement?(tag: "canvas"): HTMLCanvasElement;
  createElement?(tag: "img"): HTMLImageElement;
}

interface WindowWithHostApis extends Window {
  require?: (id: string) => unknown;
  Buffer?: BufferConstructorLike;
  ClipboardItem?: ClipboardItemConstructorLike;
  Blob?: typeof Blob;
  Image?: typeof Image;
  URL?: typeof URL;
  createEl?: <K extends keyof HTMLElementTagNameMap>(tag: K) => HTMLElementTagNameMap[K];
}

const EXTENSION_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  bmp: "image/bmp",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

/** Copies the verbatim source embed text (`item.embed.raw`) for any layout item kind. */
export async function copyEmbedText(item: LayoutItem, win?: Window): Promise<boolean> {
  const text = item.embed.raw;
  if (!text) {
    return false;
  }
  const targetWin = resolveWindow(win);
  try {
    const clipboard = targetWin?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      await clipboard.writeText(text);
      new Notice(t("copiedEmbed"));
      return true;
    }
  } catch {
    // Fall back to desktop Electron clipboard below if Web Clipboard API rejected.
  }

  if (Platform.isDesktopApp) {
    try {
      const electron = loadElectron(targetWin);
      if (typeof electron?.clipboard?.writeText === "function") {
        electron.clipboard.writeText(text);
        new Notice(t("copiedEmbed"));
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Copies an image bitmap to the OS clipboard across desktop (Electron) and mobile/web runtimes.
 * Never throws; displays a concise notice on success or failure and returns whether it succeeded.
 */
export async function copyImageBitmap(app: App, source: CopyImageSource, win?: Window): Promise<boolean> {
  const targetWin = resolveWindow(win);

  if (Platform.isDesktopApp) {
    const electron = loadElectronClipboard(targetWin);
    if (electron) {
      try {
        const ok = await copyImageDesktop(app, source, electron, targetWin);
        new Notice(t(ok ? "copiedImage" : "copyImageFailed"));
        return ok;
      } catch {
        new Notice(t("copyImageFailed"));
        return false;
      }
    }
  }

  const clipboard = targetWin?.navigator?.clipboard;
  const ClipboardItemCtor = resolveClipboardItemCtor(targetWin);
  if (!clipboard || typeof clipboard.write !== "function" || !ClipboardItemCtor) {
    new Notice(t("copyImageFailed"));
    return false;
  }

  // Construct ClipboardItem synchronously with Promise<Blob> so iOS/WebKit retains user activation.
  const pngBlobPromise = resolvePngBlob(app, source, targetWin);
  try {
    const item = new ClipboardItemCtor({ "image/png": pngBlobPromise });
    await clipboard.write([item]);
    new Notice(t("copiedImage"));
    return true;
  } catch {
    void pngBlobPromise.catch(() => {});
    new Notice(t("copyImageFailed"));
    return false;
  }
}

async function copyImageDesktop(
  app: App,
  source: CopyImageSource,
  electron: ElectronClipboardBridge,
  win: Window | undefined,
): Promise<boolean> {
  let rawBytes: Uint8Array<ArrayBuffer> | null = null;
  let mimeHint: string | null = null;

  if (source.file) {
    mimeHint = extensionMime(source.file.extension);
    try {
      rawBytes = toOwnedBytes(await app.vault.readBinary(source.file));
    } catch {
      rawBytes = null;
    }
  } else if (isHttpUrl(source.url)) {
    const response = await requestUrl({ url: source.url });
    if (typeof response.status === "number" && response.status >= 400) {
      return false;
    }
    rawBytes = toOwnedBytes(response.arrayBuffer);
    mimeHint = headerContentType(response.headers);
  }

  if (rawBytes && rawBytes.byteLength > 0) {
    const mime = detectImageMime(rawBytes) ?? mimeHint;
    const direct = createNativeImageFromBytes(electron.nativeImage, rawBytes, mime, win);
    if (direct) {
      electron.clipboard.writeImage(direct);
      return true;
    }

    // Format not directly decoded by Electron nativeImage (e.g. WebP, AVIF, SVG, GIF).
    // Vault files are same-origin so rendered imgEl can be drawn directly; remote HTTP(S)
    // images must be decoded from the CORS-free requestUrl bytes to avoid canvas tainting.
    let pngBytes: Uint8Array<ArrayBuffer> | null = null;
    if (source.file && isLoadedImage(source.imgEl)) {
      pngBytes = await tryImageElementToPngBytes(source.imgEl, win);
    }
    if (!pngBytes) {
      const pngBlob = await bytesToPngBlob(rawBytes, mime, win);
      pngBytes = pngBlob ? toOwnedBytes(await pngBlob.arrayBuffer()) : null;
    }
    if (!pngBytes && source.file && source.url) {
      const pngBlob = await loadUrlToPngBlob(source.url, win);
      pngBytes = pngBlob ? toOwnedBytes(await pngBlob.arrayBuffer()) : null;
    }
    if (pngBytes && pngBytes.byteLength > 0) {
      const converted = createNativeImageFromBytes(electron.nativeImage, pngBytes, "image/png", win);
      if (converted) {
        electron.clipboard.writeImage(converted);
        return true;
      }
    }
    return false;
  }

  if (isHttpUrl(source.url)) {
    return false;
  }

  // Out-of-vault file:/// images (served via Obsidian's same-origin resource protocol),
  // data:/blob: URLs, or vault fallback if readBinary was unavailable.
  let pngBytes: Uint8Array<ArrayBuffer> | null = null;
  if (isLoadedImage(source.imgEl)) {
    pngBytes = await tryImageElementToPngBytes(source.imgEl, win);
  }
  if (!pngBytes && source.url) {
    const pngBlob = await loadUrlToPngBlob(source.url, win);
    pngBytes = pngBlob ? toOwnedBytes(await pngBlob.arrayBuffer()) : null;
  }
  if (pngBytes && pngBytes.byteLength > 0) {
    const image = createNativeImageFromBytes(electron.nativeImage, pngBytes, "image/png", win);
    if (image) {
      electron.clipboard.writeImage(image);
      return true;
    }
  }
  return false;
}

async function resolvePngBlob(app: App, source: CopyImageSource, win: Window | undefined): Promise<Blob> {
  const BlobCtor = resolveBlobCtor(win);

  if (source.file) {
    let bytes: Uint8Array<ArrayBuffer> | null = null;
    try {
      bytes = toOwnedBytes(await app.vault.readBinary(source.file));
    } catch {
      bytes = null;
    }
    if (bytes && bytes.byteLength > 0) {
      const mime = detectImageMime(bytes) ?? extensionMime(source.file.extension);
      if (mime === "image/png") {
        return new BlobCtor([bytes], { type: "image/png" });
      }
      if (isLoadedImage(source.imgEl)) {
        const fromEl = await imageElementToPngBlob(source.imgEl, win);
        if (fromEl) {
          return fromEl;
        }
      }
      const fromBytes = await bytesToPngBlob(bytes, mime, win);
      if (fromBytes) {
        return fromBytes;
      }
    }
    if (isLoadedImage(source.imgEl)) {
      const fromEl = await imageElementToPngBlob(source.imgEl, win);
      if (fromEl) {
        return fromEl;
      }
    }
    if (source.url) {
      const fromUrl = await loadUrlToPngBlob(source.url, win);
      if (fromUrl) {
        return fromUrl;
      }
    }
    throw new Error("Could not encode vault image as PNG.");
  }

  if (isHttpUrl(source.url)) {
    const response = await requestUrl({ url: source.url });
    if (typeof response.status === "number" && response.status >= 400) {
      throw new Error(`HTTP ${response.status}`);
    }
    const bytes = toOwnedBytes(response.arrayBuffer);
    if (bytes.byteLength === 0) {
      throw new Error("Empty remote image response.");
    }
    const mime = detectImageMime(bytes) ?? headerContentType(response.headers);
    if (mime === "image/png") {
      return new BlobCtor([bytes], { type: "image/png" });
    }
    const fromBytes = await bytesToPngBlob(bytes, mime, win);
    if (fromBytes) {
      return fromBytes;
    }
    throw new Error("Could not encode remote image as PNG.");
  }

  if (isLoadedImage(source.imgEl)) {
    const fromEl = await imageElementToPngBlob(source.imgEl, win);
    if (fromEl) {
      return fromEl;
    }
  }
  if (source.url) {
    const fromUrl = await loadUrlToPngBlob(source.url, win);
    if (fromUrl) {
      return fromUrl;
    }
  }
  throw new Error("No image source available.");
}

function createNativeImageFromBytes(
  nativeImage: ElectronNativeImageModule,
  bytes: Uint8Array<ArrayBuffer>,
  mime: string | null,
  win: Window | undefined,
): ElectronNativeImageInstance | null {
  const bufferCtor = resolveBufferCtor(win);
  if (typeof nativeImage.createFromBuffer === "function") {
    try {
      const input = bufferCtor ? bufferCtor.from(bytes) : bytes;
      const image = nativeImage.createFromBuffer(input);
      if (image && !image.isEmpty()) {
        return image;
      }
    } catch {
      // Fall back to createFromDataURL when Buffer is unavailable or rejected.
    }
  }

  const dataUrlSupported = mime === null || mime === "image/png" || mime === "image/jpeg" || mime === "image/bmp";
  if (typeof nativeImage.createFromDataURL === "function" && dataUrlSupported) {
    try {
      const dataUrl = `data:${mime ?? "image/png"};base64,${bytesToBase64(bytes, win)}`;
      const image = nativeImage.createFromDataURL(dataUrl);
      if (image && !image.isEmpty()) {
        return image;
      }
    } catch {
      return null;
    }
  }
  return null;
}

async function bytesToPngBlob(
  bytes: Uint8Array<ArrayBuffer>,
  mime: string | null,
  win: Window | undefined,
): Promise<Blob | null> {
  const BlobCtor = resolveBlobCtor(win);
  const blob = new BlobCtor([bytes], { type: mime ?? "application/octet-stream" });

  if (mime !== "image/svg+xml") {
    const bitmap = await tryCreateImageBitmap(blob, win);
    if (bitmap) {
      try {
        const png = await drawSourceToPngBlob(bitmap, bitmap.width, bitmap.height, win);
        if (png) {
          return png;
        }
      } finally {
        bitmap.close?.();
      }
    }
  }

  const hostWin: WindowWithHostApis | undefined = win;
  const urlApi = hostWin?.URL ?? (typeof URL !== "undefined" ? URL : undefined);
  if (urlApi && typeof urlApi.createObjectURL === "function") {
    const objectUrl = urlApi.createObjectURL(blob);
    try {
      const img = await loadImage(objectUrl, win);
      if (img) {
        const png = await imageElementToPngBlob(img, win);
        if (png) {
          return png;
        }
      }
    } finally {
      urlApi.revokeObjectURL?.(objectUrl);
    }
  }

  const dataUrl = `data:${mime ?? "image/png"};base64,${bytesToBase64(bytes, win)}`;
  const img = await loadImage(dataUrl, win);
  return img ? imageElementToPngBlob(img, win) : null;
}

async function tryCreateImageBitmap(blob: Blob, win: Window | undefined): Promise<ImageBitmap | null> {
  try {
    if (win && typeof win.createImageBitmap === "function") {
      return await win.createImageBitmap(blob);
    }
    if (typeof createImageBitmap === "function") {
      return await createImageBitmap(blob);
    }
  } catch {
    // Fall back to Image decoding.
  }
  return null;
}

async function loadUrlToPngBlob(url: string, win: Window | undefined): Promise<Blob | null> {
  const img = await loadImage(url, win);
  return img ? imageElementToPngBlob(img, win) : null;
}

async function tryImageElementToPngBytes(img: HTMLImageElement, win: Window | undefined): Promise<Uint8Array<ArrayBuffer> | null> {
  const blob = await imageElementToPngBlob(img, win);
  if (!blob) {
    return null;
  }
  try {
    return toOwnedBytes(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

function imageElementToPngBlob(img: HTMLImageElement, win: Window | undefined): Promise<Blob | null> {
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  return drawSourceToPngBlob(img, width, height, win);
}

async function drawSourceToPngBlob(
  source: CanvasImageSource,
  width: number,
  height: number,
  win: Window | undefined,
): Promise<Blob | null> {
  if (!(width > 0 && height > 0)) {
    return null;
  }
  const canvas = createOffscreenCanvas(win);
  if (!canvas) {
    return null;
  }
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }
  try {
    ctx.drawImage(source, 0, 0, width, height);
  } catch {
    return null;
  }
  return canvasToPngBlob(canvas, win);
}

function createOffscreenCanvas(win: Window | undefined): HTMLCanvasElement | null {
  const hostWin: WindowWithHostApis | undefined = win;
  if (typeof hostWin?.createEl === "function") {
    return hostWin.createEl("canvas");
  }
  const hostDoc: HostDocumentLike | undefined = win?.document ?? (typeof document !== "undefined" ? document : undefined);
  if (typeof hostDoc?.createElement === "function") {
    return hostDoc.createElement("canvas");
  }
  if (typeof createEl === "function") {
    return createEl("canvas");
  }
  return null;
}

async function canvasToPngBlob(canvas: HTMLCanvasElement, win: Window | undefined): Promise<Blob | null> {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((result) => resolve(result), "image/png");
      } catch {
        resolve(null);
      }
    });
    if (blob && blob.size > 0) {
      return blob;
    }
  }
  if (typeof canvas.toDataURL === "function") {
    try {
      const dataUrl = canvas.toDataURL("image/png");
      const bytes = dataUrlToBytes(dataUrl, win);
      if (bytes && bytes.byteLength > 0) {
        const BlobCtor = resolveBlobCtor(win);
        return new BlobCtor([bytes], { type: "image/png" });
      }
    } catch {
      return null;
    }
  }
  return null;
}

function loadImage(url: string, win: Window | undefined): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const hostWin: WindowWithHostApis | undefined = win;
    const ImageCtor = hostWin?.Image ?? (typeof Image !== "undefined" ? Image : undefined);
    const hostDoc: HostDocumentLike | undefined = win?.document ?? (typeof document !== "undefined" ? document : undefined);
    const img = ImageCtor
      ? new ImageCtor()
      : typeof hostWin?.createEl === "function"
        ? hostWin.createEl("img")
        : typeof hostDoc?.createElement === "function"
          ? hostDoc.createElement("img")
          : typeof createEl === "function"
            ? createEl("img")
            : null;
    if (!img) {
      resolve(null);
      return;
    }
    const finish = (result: HTMLImageElement | null): void => {
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

function isLoadedImage(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function extensionMime(extension: string | undefined): string | null {
  if (!extension) {
    return null;
  }
  return EXTENSION_MIMES[extension.toLowerCase()] ?? null;
}

function headerContentType(headers: Record<string, string> | undefined): string | null {
  if (!headers) {
    return null;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "content-type" && typeof value === "string") {
      const mime = value.split(";")[0]?.trim().toLowerCase();
      if (mime && mime.startsWith("image/")) {
        return mime;
      }
    }
  }
  return null;
}

/** Sniffs common image MIME types from magic bytes so Electron/Blob pipelines choose the right decoder. */
export function detectImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.length >= 12
    && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
    && bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69
    && (bytes[11] === 0x66 || bytes[11] === 0x73)
  ) {
    return "image/avif";
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return "image/x-icon";
  }
  if (looksLikeSvg(bytes)) {
    return "image/svg+xml";
  }
  return null;
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  const sample = bytes.subarray(start, Math.min(bytes.length, start + 512));
  let head = "";
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample[i];
    if (code === 0) {
      return false;
    }
    head += String.fromCharCode(code);
  }
  const trimmed = head.trimStart().toLowerCase();
  if (trimmed.startsWith("<svg")) {
    return true;
  }
  return (trimmed.startsWith("<?xml") || trimmed.startsWith("<!--")) && trimmed.includes("<svg");
}

function toOwnedBytes(input: ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
  const view = input instanceof Uint8Array ? input : new Uint8Array(input);
  const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
  copy.set(view);
  return copy;
}

function bytesToBase64(bytes: Uint8Array, win: Window | undefined): string {
  const chunks: string[] = [];
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  const binary = chunks.join("");
  return win && typeof win.btoa === "function" ? win.btoa(binary) : btoa(binary);
}

function dataUrlToBytes(dataUrl: string, win: Window | undefined): Uint8Array<ArrayBuffer> | null {
  const marker = ";base64,";
  const index = dataUrl.indexOf(marker);
  if (!dataUrl.startsWith("data:") || index === -1) {
    return null;
  }
  const payload = dataUrl.slice(index + marker.length);
  const binary = win && typeof win.atob === "function" ? win.atob(payload) : atob(payload);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function resolveWindow(win: Window | undefined): Window | undefined {
  return win ?? (typeof window !== "undefined" ? window : undefined);
}

function windowCandidates(win: Window | undefined): Window[] {
  const mainWin = typeof window !== "undefined" ? window : undefined;
  const list: Window[] = [];
  if (win) {
    list.push(win);
  }
  if (mainWin && mainWin !== win) {
    list.push(mainWin);
  }
  return list;
}

function loadElectron(win: Window | undefined): ElectronModule | null {
  for (const candidate of windowCandidates(win)) {
    const hostCandidate: WindowWithHostApis = candidate;
    const loader = hostCandidate.require;
    if (typeof loader !== "function") {
      continue;
    }
    try {
      const mod = loader("electron");
      if (typeof mod === "object" && mod !== null) {
        return mod;
      }
    } catch {
      // Try next window candidate.
    }
  }
  return null;
}

function loadElectronClipboard(win: Window | undefined): ElectronClipboardBridge | null {
  const electron = loadElectron(win);
  const clipboard = electron?.clipboard;
  const nativeImage = electron?.nativeImage;
  if (!clipboard || typeof clipboard.writeImage !== "function" || !nativeImage) {
    return null;
  }
  if (typeof nativeImage.createFromBuffer !== "function" && typeof nativeImage.createFromDataURL !== "function") {
    return null;
  }
  return {
    clipboard: {
      writeImage: (image) => clipboard.writeImage?.(image),
      writeText: clipboard.writeText ? (text) => clipboard.writeText?.(text) : undefined,
    },
    nativeImage,
  };
}

function resolveBufferCtor(win: Window | undefined): BufferConstructorLike | null {
  for (const candidate of windowCandidates(win)) {
    const hostCandidate: WindowWithHostApis = candidate;
    const ctor = hostCandidate.Buffer;
    if (ctor && typeof ctor.from === "function") {
      return ctor;
    }
  }
  return null;
}

function resolveClipboardItemCtor(win: Window | undefined): ClipboardItemConstructorLike | null {
  const hostWin: WindowWithHostApis | undefined = win;
  const fromWin = hostWin?.ClipboardItem;
  if (typeof fromWin === "function") {
    return fromWin;
  }
  return typeof ClipboardItem === "function" ? ClipboardItem : null;
}

function resolveBlobCtor(win: Window | undefined): typeof Blob {
  const hostWin: WindowWithHostApis | undefined = win;
  const fromWin = hostWin?.Blob;
  return typeof fromWin === "function" ? fromWin : Blob;
}
