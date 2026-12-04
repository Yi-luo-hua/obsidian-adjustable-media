import { Platform } from "obsidian";

import { deriveExternalPartPaths, ensurePngExtension, joinFsPath } from "./pngTiles.ts";

/**
 * Lazy desktop-only Electron viewport capture and save-dialog bridge.
 *
 * Keeps zero static imports of `electron`, `@electron/remote`, or Node modules so
 * mobile builds never execute or resolve desktop runtime dependencies.
 */

export interface DesktopCaptureBridge {
  /** Capture the full viewport of `win` as PNG bytes, or return `null` if no matching webContents is available. */
  captureViewportPng(win: Window): Promise<Uint8Array<ArrayBuffer> | null>;
}

export type SaveDialogResult =
  | { readonly status: "selected"; readonly filePath: string }
  | { readonly status: "canceled" }
  | { readonly status: "unavailable" };

export interface DesktopFileSaveBridge {
  /** Open the native OS save dialog for a PNG file on desktop. */
  pickSavePngPath(win: Window, defaultFileName: string, title: string, defaultDir?: string): Promise<SaveDialogResult>;
  /** Allocate collision-free external paths for multi-part exports without overwriting unrelated sibling files. */
  allocateExternalPartPaths?(win: Window, chosenFilePath: string, partCount: number): Promise<string[]>;
  /** Write raw PNG bytes to an absolute external filesystem path on desktop. */
  writeExternalPngFile(win: Window, filePath: string, data: Uint8Array<ArrayBuffer>, exclusive?: boolean): Promise<void>;
}

interface ElectronNativeImage {
  isEmpty?(): boolean;
  toPNG(): Uint8Array;
}

interface ElectronWebContents {
  readonly id?: number;
  getZoomFactor?(): number;
  capturePage(rect?: { x: number; y: number; width: number; height: number }): Promise<ElectronNativeImage>;
}

interface ElectronBrowserWindow {
  readonly webContents?: ElectronWebContents;
  isDestroyed?(): boolean;
  isVisible?(): boolean;
  getTitle?(): string;
  getContentBounds?(): { width: number; height: number };
}

interface ElectronSaveDialogOptions {
  readonly title?: string;
  readonly defaultPath?: string;
  readonly filters?: ReadonlyArray<{ readonly name: string; readonly extensions: readonly string[] }>;
}

interface ElectronSaveDialogResponse {
  readonly canceled?: boolean;
  readonly filePath?: string;
}

interface ElectronRemoteModule {
  getCurrentWebContents?(): ElectronWebContents | null | undefined;
  getCurrentWindow?(): ElectronBrowserWindow | null | undefined;
  dialog?: {
    showSaveDialog?(
      browserWindowOrOptions: ElectronBrowserWindow | ElectronSaveDialogOptions,
      options?: ElectronSaveDialogOptions,
    ): Promise<ElectronSaveDialogResponse>;
  };
  BrowserWindow?: {
    getFocusedWindow?(): ElectronBrowserWindow | null | undefined;
    getAllWindows?(): ElectronBrowserWindow[];
  };
}

interface NodeFsPromisesModule {
  access?(filePath: string): Promise<void>;
  writeFile?(filePath: string, data: Uint8Array, options?: { flag?: string }): Promise<void>;
}

interface WindowWithRequire extends Window {
  require?: (id: string) => unknown;
}

function loadElectronRemote(win: Window | undefined): ElectronRemoteModule | null {
  if (!win) return null;
  const loader = (win as WindowWithRequire).require;
  if (typeof loader !== "function") return null;
  try {
    const mod = loader("@electron/remote");
    return typeof mod === "object" && mod !== null ? mod : null;
  } catch {
    return null;
  }
}

/**
 * `@electron/remote` returns fresh IPC Proxy wrappers across calls, so reference inequality
 * (`a !== b`) is unreliable. Prefer numeric `webContents.id` whenever available.
 */
function isSameWebContents(
  candidate: ElectronWebContents | null | undefined,
  main: ElectronWebContents | null | undefined,
  mainId: number | null,
): boolean {
  if (!candidate) return false;
  if (mainId !== null && typeof candidate.id === "number") {
    return candidate.id === mainId;
  }
  return main !== null && main !== undefined && candidate === main;
}

function isUsablePopoutWindow(
  candidate: ElectronBrowserWindow | null | undefined,
  mainWebContents: ElectronWebContents | null,
  mainId: number | null,
): candidate is ElectronBrowserWindow & { readonly webContents: ElectronWebContents } {
  return Boolean(
    candidate
    && !candidate.isDestroyed?.()
    && candidate.isVisible?.() !== false
    && candidate.webContents
    && !isSameWebContents(candidate.webContents, mainWebContents, mainId),
  );
}

function matchesContentSize(candidate: ElectronBrowserWindow & { readonly webContents: ElectronWebContents }, win: Window): boolean {
  const bounds = candidate.getContentBounds?.();
  if (!bounds) return false;
  const rawZoom = candidate.webContents.getZoomFactor?.();
  const zoom = typeof rawZoom === "number" && Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
  // Electron content bounds are in DIP while `win.innerWidth`/`innerHeight` are CSS px divided by zoom factor.
  const expectedWidthCss = bounds.width / zoom;
  const expectedHeightCss = bounds.height / zoom;
  return Math.abs(expectedWidthCss - win.innerWidth) <= 4 && Math.abs(expectedHeightCss - win.innerHeight) <= 4;
}

function resolveWebContents(win: Window): ElectronWebContents | null {
  const mainWin = typeof window !== "undefined" ? window : undefined;
  const isMainWindow = mainWin === undefined || win === mainWin;

  if (isMainWindow) {
    const remote = loadElectronRemote(win);
    return remote?.getCurrentWebContents?.() ?? null;
  }

  const mainRemote = loadElectronRemote(mainWin);
  const mainWebContents = mainRemote?.getCurrentWebContents?.() ?? null;
  const mainId = typeof mainWebContents?.id === "number" ? mainWebContents.id : null;

  // Pop-out windows may expose their own `@electron/remote` binding distinct from main's.
  const popoutRemote = loadElectronRemote(win);
  const direct = popoutRemote?.getCurrentWebContents?.() ?? null;
  if (direct && !isSameWebContents(direct, mainWebContents, mainId)) {
    return direct;
  }

  const browserWindowApi = popoutRemote?.BrowserWindow ?? mainRemote?.BrowserWindow;
  if (!browserWindowApi) return null;

  if (typeof win.document?.hasFocus === "function" && win.document.hasFocus()) {
    const focused = browserWindowApi.getFocusedWindow?.();
    if (isUsablePopoutWindow(focused, mainWebContents, mainId)) {
      return focused.webContents;
    }
  }

  const others = (browserWindowApi.getAllWindows?.() ?? []).filter(
    (candidate): candidate is ElectronBrowserWindow & { readonly webContents: ElectronWebContents } =>
      isUsablePopoutWindow(candidate, mainWebContents, mainId),
  );
  if (others.length === 0) return null;
  if (others.length === 1) return others[0].webContents;

  const title = win.document?.title ?? "";
  const titleMatches = title ? others.filter((candidate) => candidate.getTitle?.() === title) : [];
  if (titleMatches.length === 1) return titleMatches[0].webContents;

  const pool = titleMatches.length > 1 ? titleMatches : others;
  const sizeMatch = pool.find((candidate) => matchesContentSize(candidate, win));
  return sizeMatch?.webContents ?? null;
}

function toArrayBufferBytes(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(raw.byteLength));
  copy.set(raw);
  return copy;
}

/**
 * Capture the full viewport of `win` via Electron's `webContents.capturePage()`.
 * Always throws before touching `require` on non-desktop runtimes.
 */
export async function captureViewportPng(win: Window): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!Platform.isDesktopApp) {
    throw new Error("PNG capture is only available in the Obsidian desktop app.");
  }
  const webContents = resolveWebContents(win);
  if (!webContents || typeof webContents.capturePage !== "function") {
    return null;
  }
  const image = await webContents.capturePage();
  if (image.isEmpty?.()) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  return toArrayBufferBytes(image.toPNG());
}

export const desktopCaptureBridge: DesktopCaptureBridge = {
  captureViewportPng,
};

function loadNodeFsPromises(win: Window | undefined): NodeFsPromisesModule | null {
  const candidates = [win, typeof window !== "undefined" ? window : undefined];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const loader = (candidate as WindowWithRequire).require;
    if (typeof loader !== "function") continue;
    try {
      const mod = loader("fs/promises");
      if (typeof mod === "object" && mod !== null && typeof (mod as NodeFsPromisesModule).writeFile === "function") {
        return mod;
      }
    } catch {
      // Try fallback window
    }
  }
  return null;
}

/**
 * Prompt the user with the native OS Save dialog on desktop.
 * Never touches Electron/Node APIs on non-desktop runtimes.
 */
export async function pickSavePngPath(
  win: Window,
  defaultFileName: string,
  title: string,
  defaultDir?: string,
): Promise<SaveDialogResult> {
  if (!Platform.isDesktopApp) {
    return { status: "unavailable" };
  }
  const mainWin = typeof window !== "undefined" ? window : undefined;
  const remote = loadElectronRemote(win) ?? (mainWin && mainWin !== win ? loadElectronRemote(mainWin) : null);
  const dialog = remote?.dialog;
  if (!dialog || typeof dialog.showSaveDialog !== "function") {
    return { status: "unavailable" };
  }
  const safeName = ensurePngExtension(defaultFileName) || "export.png";
  const defaultPath = defaultDir ? joinFsPath(defaultDir, safeName) : safeName;
  const dialogOptions: ElectronSaveDialogOptions = {
    title,
    defaultPath,
    filters: [{ name: "PNG", extensions: ["png"] }],
  };
  const ownerWindow = remote?.BrowserWindow?.getFocusedWindow?.() ?? remote?.getCurrentWindow?.() ?? undefined;
  const response = ownerWindow && !ownerWindow.isDestroyed?.()
    ? await dialog.showSaveDialog(ownerWindow, dialogOptions)
    : await dialog.showSaveDialog(dialogOptions);
  if (!response || response.canceled || !response.filePath) {
    return { status: "canceled" };
  }
  const normalized = ensurePngExtension(response.filePath);
  if (!normalized) {
    return { status: "canceled" };
  }
  return { status: "selected", filePath: normalized };
}

const MAX_EXTERNAL_COLLISION_ATTEMPTS = 1000;

async function externalFileExists(fsMod: NodeFsPromisesModule, filePath: string): Promise<boolean> {
  if (typeof fsMod.access !== "function") {
    return false;
  }
  try {
    await fsMod.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Allocate external PNG paths from a user-selected save path.
 * Single-part exports honor the exact OS Save-As confirmation; multi-part exports find a
 * collision-free stem (`-001`, `-002`, ...) so sibling files are never silently overwritten.
 */
export async function allocateExternalPartPaths(
  win: Window,
  chosenFilePath: string,
  partCount: number,
): Promise<string[]> {
  if (!Platform.isDesktopApp) {
    throw new Error("External PNG file saving is only available in the Obsidian desktop app.");
  }
  const initial = deriveExternalPartPaths(chosenFilePath, partCount, 1);
  if (partCount <= 1 || initial.length === 0) {
    return initial;
  }
  const fsMod = loadNodeFsPromises(win);
  if (!fsMod || typeof fsMod.access !== "function") {
    return initial;
  }
  for (let attempt = 1; attempt <= MAX_EXTERNAL_COLLISION_ATTEMPTS; attempt += 1) {
    const candidates = deriveExternalPartPaths(chosenFilePath, partCount, attempt);
    let collision = false;
    for (const candidate of candidates) {
      if (await externalFileExists(fsMod, candidate)) {
        collision = true;
        break;
      }
    }
    if (!collision) {
      return candidates;
    }
  }
  throw new Error("Could not allocate collision-free external PNG export paths.");
}

/** Write PNG bytes to an external filesystem path on desktop using lazy `fs/promises`. */
export async function writeExternalPngFile(
  win: Window,
  filePath: string,
  data: Uint8Array<ArrayBuffer>,
  exclusive = false,
): Promise<void> {
  if (!Platform.isDesktopApp) {
    throw new Error("External PNG file saving is only available in the Obsidian desktop app.");
  }
  const fsMod = loadNodeFsPromises(win);
  if (!fsMod?.writeFile) {
    throw new Error("Desktop filesystem bridge is unavailable.");
  }
  if (exclusive) {
    await fsMod.writeFile(filePath, data, { flag: "wx" });
  } else {
    await fsMod.writeFile(filePath, data);
  }
}

export const desktopFileSaveBridge: DesktopFileSaveBridge = {
  pickSavePngPath,
  allocateExternalPartPaths,
  writeExternalPngFile,
};
