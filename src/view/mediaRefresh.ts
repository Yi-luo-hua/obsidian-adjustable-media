import { TFile, type App, type Plugin } from "obsidian";

import { isRefreshableMediaExtension, withMediaRevision } from "../layout/mediaUrl.ts";
import { setBounded } from "../layout/viewProjection.ts";
import { videoPreviewUrl } from "./videoSource.ts";

export type LiveMediaKind = "image" | "video";

export interface MediaRefreshOptions {
  /** Debounce window (ms) to coalesce rapid repeated `modify` events per vault file path. */
  debounceMs?: number;
  /** Invoked when a tracked or cached media file is invalidated by `modify`, `rename`, or `delete`. */
  onInvalidate?: (path: string) => void;
  /** Optional timer provider (defaults to the main workspace window). */
  timers?: Pick<Window, "setTimeout" | "clearTimeout">;
}

interface TrackedEntry {
  path: string;
  el: HTMLImageElement | HTMLVideoElement;
  kind: LiveMediaKind;
}

const DEFAULT_DEBOUNCE_MS = 100;
const MAX_REVISIONS = 500;

/** Mounted live `<img>` / `<video>` elements indexed by stable vault `TFile.path`. */
const trackedByPath = new Map<string, Set<TrackedEntry>>();
/** Latest cache-bust revision per modified vault `TFile.path` in the current plugin session. */
const revisionsByPath = new Map<string, string>();
let revisionSequence = 0;

/**
 * Registers a mounted live media element under its stable vault `TFile.path`.
 * Callers MUST NOT register elements from `staticExport: true` snapshots, and should pass the
 * returned cleanup function to `component.register(...)`.
 */
export function trackLiveMedia(
  path: string,
  el: HTMLImageElement | HTMLVideoElement,
  kind: LiveMediaKind,
): () => void {
  const entry: TrackedEntry = { path, el, kind };
  addEntry(entry);
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;
    removeEntry(entry);
  };
}

/**
 * Applies the latest session cache-bust revision for a vault file that was modified in-place,
 * or returns `url` untouched when the file has not been modified in this session.
 */
export function liveMediaUrl(url: string, filePath?: string | null): string {
  if (!filePath) {
    return url;
  }
  const revision = revisionsByPath.get(filePath);
  return revision ? withMediaRevision(url, revision) : url;
}

/** Number of live tracked media elements (all paths, or a specific vault path). */
export function trackedLiveMediaCount(path?: string): number {
  if (path !== undefined) {
    return trackedByPath.get(path)?.size ?? 0;
  }
  let total = 0;
  for (const bucket of trackedByPath.values()) {
    total += bucket.size;
  }
  return total;
}

/**
 * Invalidates cached dimensions for `file.path`, records a fresh monotonic cache-bust revision,
 * prunes detached entries, and reloads every connected live `<img>` / `<video>` across all panes
 * and windows referencing `file.path`.
 */
export function refreshMediaFile(
  app: App,
  file: TFile,
  onInvalidate?: (path: string) => void,
): number {
  const path = file.path;
  const mtime = file.stat?.mtime ?? 0;
  const revision = `${mtime}-${++revisionSequence}`;
  setBounded(revisionsByPath, path, revision, MAX_REVISIONS);
  onInvalidate?.(path);

  const bucket = trackedByPath.get(path);
  if (!bucket) {
    return 0;
  }

  const baseUrl = app.vault.getResourcePath(file);
  let refreshed = 0;
  for (const entry of [...bucket]) {
    if (entry.el.isConnected === false) {
      removeEntry(entry);
      continue;
    }
    reloadElement(entry, baseUrl, revision);
    refreshed += 1;
  }
  return refreshed;
}

/** Re-keys live registry entries and invalidates cached sizes when an attachment is renamed. */
export function renameTrackedMedia(
  oldPath: string,
  newPath: string,
  onInvalidate?: (path: string) => void,
): void {
  if (oldPath === newPath) {
    return;
  }
  onInvalidate?.(oldPath);
  const revision = revisionsByPath.get(oldPath);
  if (revision !== undefined) {
    revisionsByPath.delete(oldPath);
    setBounded(revisionsByPath, newPath, revision, MAX_REVISIONS);
  }
  const existing = trackedByPath.get(oldPath);
  if (!existing) {
    return;
  }
  trackedByPath.delete(oldPath);
  let destination = trackedByPath.get(newPath);
  for (const entry of existing) {
    if (entry.el.isConnected === false) {
      continue;
    }
    entry.path = newPath;
    if (!destination) {
      destination = new Set();
      trackedByPath.set(newPath, destination);
    }
    destination.add(entry);
  }
}

/** Removes cached size and revision state when an attachment is deleted. */
export function clearTrackedMedia(path: string, onInvalidate?: (path: string) => void): void {
  onInvalidate?.(path);
  revisionsByPath.delete(path);
  trackedByPath.delete(path);
}

/**
 * Installs a single plugin-level vault subscription for image/video attachment updates,
 * coalescing rapid `modify` bursts per file path and cleaning up all timers/state on unload.
 */
export function registerMediaRefresh(plugin: Plugin, options: MediaRefreshOptions = {}): void {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const onInvalidate = options.onInvalidate ?? (() => {});
  const timers = options.timers ?? plugin.app.workspace.containerEl?.win ?? window;
  const pending = new Map<string, { file: TFile; timer: number }>();
  let unloaded = false;

  const clearPending = (path: string): void => {
    const entry = pending.get(path);
    if (!entry) {
      return;
    }
    timers.clearTimeout(entry.timer);
    pending.delete(path);
  };

  const flush = (path: string): void => {
    const entry = pending.get(path);
    if (!entry) {
      return;
    }
    pending.delete(path);
    if (unloaded) {
      return;
    }
    if (typeof plugin.app.vault.getAbstractFileByPath === "function"
      && plugin.app.vault.getAbstractFileByPath(entry.file.path) !== entry.file) {
      return;
    }
    refreshMediaFile(plugin.app, entry.file, onInvalidate);
  };

  plugin.registerEvent(plugin.app.vault.on("modify", (file) => {
    if (unloaded || !(file instanceof TFile) || !isRefreshableMediaExtension(file.extension)) {
      return;
    }
    const path = file.path;
    clearPending(path);
    const timer = timers.setTimeout(() => flush(path), debounceMs);
    pending.set(path, { file, timer });
  }));

  plugin.registerEvent(plugin.app.vault.on("rename", (file, oldPath) => {
    if (unloaded || !(file instanceof TFile)) {
      return;
    }
    clearPending(oldPath);
    if (isRefreshableMediaExtension(file.extension) || trackedByPath.has(oldPath) || revisionsByPath.has(oldPath)) {
      renameTrackedMedia(oldPath, file.path, onInvalidate);
    }
  }));

  plugin.registerEvent(plugin.app.vault.on("delete", (file) => {
    if (unloaded || !(file instanceof TFile)) {
      return;
    }
    clearPending(file.path);
    if (isRefreshableMediaExtension(file.extension) || trackedByPath.has(file.path) || revisionsByPath.has(file.path)) {
      clearTrackedMedia(file.path, onInvalidate);
    }
  }));

  plugin.register(() => {
    unloaded = true;
    for (const entry of pending.values()) {
      timers.clearTimeout(entry.timer);
    }
    pending.clear();
    trackedByPath.clear();
    revisionsByPath.clear();
  });
}

function reloadElement(entry: TrackedEntry, baseUrl: string, revision: string): void {
  const currentSrc = entry.el.getAttribute("src") ?? entry.el.src ?? "";
  const hashIndex = currentSrc.indexOf("#");
  const fragment = hashIndex === -1 ? "" : currentSrc.slice(hashIndex);
  const rawBase = baseUrl || currentSrc;
  let targetUrl = fragment && !rawBase.includes("#") ? `${rawBase}${fragment}` : rawBase;
  if (entry.kind === "video") {
    targetUrl = videoPreviewUrl(targetUrl);
  }
  const nextSrc = withMediaRevision(targetUrl, revision);
  if (typeof entry.el.setAttribute === "function") {
    entry.el.setAttribute("src", nextSrc);
  } else {
    entry.el.src = nextSrc;
  }
  if (entry.kind === "video" && typeof (entry.el as HTMLVideoElement).load === "function") {
    (entry.el as HTMLVideoElement).load();
  }
}

function addEntry(entry: TrackedEntry): void {
  let bucket = trackedByPath.get(entry.path);
  if (!bucket) {
    bucket = new Set();
    trackedByPath.set(entry.path, bucket);
  }
  bucket.add(entry);
}

function removeEntry(entry: TrackedEntry): void {
  const bucket = trackedByPath.get(entry.path);
  if (!bucket) {
    return;
  }
  bucket.delete(entry);
  if (bucket.size === 0) {
    trackedByPath.delete(entry.path);
  }
}
