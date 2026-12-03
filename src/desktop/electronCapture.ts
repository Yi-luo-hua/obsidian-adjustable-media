import { Platform } from "obsidian";

/**
 * Lazy desktop-only Electron viewport capture bridge.
 *
 * Keeps zero static imports of `electron`, `@electron/remote`, or Node modules so
 * mobile builds never execute or resolve desktop runtime dependencies.
 */

export interface DesktopCaptureBridge {
  /** Capture the full viewport of `win` as PNG bytes, or return `null` if no matching webContents is available. */
  captureViewportPng(win: Window): Promise<Uint8Array<ArrayBuffer> | null>;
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

interface ElectronRemoteModule {
  getCurrentWebContents?(): ElectronWebContents | null | undefined;
  BrowserWindow?: {
    getFocusedWindow?(): ElectronBrowserWindow | null | undefined;
    getAllWindows?(): ElectronBrowserWindow[];
  };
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
