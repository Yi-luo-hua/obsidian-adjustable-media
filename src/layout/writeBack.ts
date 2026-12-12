import { MarkdownView, Platform, editorInfoField, editorLivePreviewField, normalizePath, type App, type Editor, type TFile } from "obsidian";
import { EditorView } from "@codemirror/view";

import { canvasEditor } from "../view/canvas.ts";
import { applyEditsToEditor, applyEditsToText, type BlockEdit, type EditFailure } from "./edits.ts";
import { applyEditsToView } from "./editorTransaction.ts";
import type { SourceAssertion } from "./sourceAssertions.ts";
import { bindBlockEdits } from "./blockIdentity.ts";
import { snapshotForState } from "./documentSnapshot.ts";

export type WriteResult = { ok: true } | EditFailure;

export interface WriteOptions {
  editor?: Editor;
  view?: EditorView;
  typing?: boolean;
  finishWrapping?: boolean;
  /** Live Preview viewport captured as a pasted image embed arrives. */
  pasteScroll?: ReturnType<EditorView["scrollSnapshot"]>;
  readSet?: readonly SourceAssertion[];
}

/** Explicit onboarding action: create a fresh example folder, never modify an existing note. */
export async function writeExampleNote(
  app: App,
  name: string,
  text: string,
  assets: readonly { name: string; data: Uint8Array<ArrayBuffer> }[],
  folderName: string,
): Promise<TFile> {
  let folder = folderName;
  for (let suffix = 2; app.vault.getAbstractFileByPath(folder); suffix++) folder = `${folderName} ${suffix}`;
  await app.vault.createFolder(folder);
  if (assets.length > 0) {
    await app.vault.createFolder(`${folder}/assets`);
    for (const asset of assets) await app.vault.createBinary(`${folder}/assets/${asset.name}`, asset.data.buffer);
  }
  return app.vault.create(`${folder}/${name}.md`, text);
}

interface AttachmentPathResolver {
  getAvailablePathForAttachment?(filename: string, sourcePath?: string): Promise<string>;
}

interface VaultAdapterExists {
  exists?(normalizedPath: string, sensitive?: boolean): Promise<boolean>;
}

const MAX_EXPORT_PATH_ATTEMPTS = 10_000;

function safeNormalizePath(path: string): string {
  const cleaned = path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
  return typeof normalizePath === "function" ? normalizePath(cleaned) : cleaned;
}

function parentDir(vaultPath: string): string {
  const slash = vaultPath.lastIndexOf("/");
  return slash > 0 ? vaultPath.slice(0, slash) : "";
}

function joinVaultPath(folder: string, filename: string): string {
  return safeNormalizePath(folder ? `${folder}/${filename}` : filename);
}

function sanitizeExportBaseName(baseName: string): string {
  const cleaned = baseName
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned || "export";
}

function formatPartIndex(index: number, total: number): string {
  return String(index).padStart(Math.max(3, String(total).length), "0");
}

async function vaultPathExists(app: App, vaultPath: string): Promise<boolean> {
  if (app.vault.getAbstractFileByPath(vaultPath)) {
    return true;
  }
  const adapter = app.vault.adapter as VaultAdapterExists | undefined;
  if (typeof adapter?.exists === "function") {
    try {
      return await adapter.exists(vaultPath);
    } catch {
      return false;
    }
  }
  return false;
}

async function ensureVaultFolder(app: App, folder: string): Promise<void> {
  const segments = folder.split("/").filter(Boolean);
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    if (!(await vaultPathExists(app, current))) {
      try {
        await app.vault.createFolder(current);
      } catch (error) {
        if (!(await vaultPathExists(app, current))) {
          throw error;
        }
      }
    }
  }
}

/**
 * Allocate one or more non-colliding vault paths for binary export assets (never modifies notes).
 * Uses `app.fileManager.getAvailablePathForAttachment` on Obsidian 1.5.7+ and falls back to the
 * source note's parent folder on Obsidian 1.5.0–1.5.6. Multi-part exports share a single base stem
 * (`Note-001.png`, `Note-002.png`, ...).
 */
export async function allocateExportPaths(
  app: App,
  sourcePath: string,
  baseName: string,
  partCount: number,
  ext = "png",
): Promise<string[]> {
  if (!Number.isFinite(partCount) || partCount <= 0) {
    return [];
  }
  const count = Math.floor(partCount);
  const safeBase = sanitizeExportBaseName(baseName);
  const safeExt = ext.replace(/^\.+/, "").trim() || "png";
  const fileManager = app.fileManager as AttachmentPathResolver | undefined;
  const resolveAttachment = typeof fileManager?.getAvailablePathForAttachment === "function"
    ? fileManager.getAvailablePathForAttachment.bind(fileManager)
    : null;

  if (count === 1) {
    if (resolveAttachment) {
      const resolved = await resolveAttachment(`${safeBase}.${safeExt}`, sourcePath);
      return [safeNormalizePath(resolved)];
    }
    const folder = parentDir(safeNormalizePath(sourcePath));
    for (let attempt = 1; attempt <= MAX_EXPORT_PATH_ATTEMPTS; attempt += 1) {
      const stem = attempt === 1 ? safeBase : `${safeBase} ${attempt}`;
      const candidate = joinVaultPath(folder, `${stem}.${safeExt}`);
      if (!(await vaultPathExists(app, candidate))) {
        return [candidate];
      }
    }
    throw new Error(`Could not allocate a unique export path for "${safeBase}.${safeExt}".`);
  }

  const firstSuffix = formatPartIndex(1, count);
  let folder = parentDir(safeNormalizePath(sourcePath));
  let firstBaseFree = true;
  if (resolveAttachment) {
    const probe = safeNormalizePath(await resolveAttachment(`${safeBase}-${firstSuffix}.${safeExt}`, sourcePath));
    folder = parentDir(probe);
    const expectedBaseFirst = joinVaultPath(folder, `${safeBase}-${firstSuffix}.${safeExt}`);
    firstBaseFree = probe === expectedBaseFirst;
  }

  for (let attempt = 1; attempt <= MAX_EXPORT_PATH_ATTEMPTS; attempt += 1) {
    if (attempt === 1 && !firstBaseFree) {
      continue;
    }
    const stem = attempt === 1 ? safeBase : `${safeBase} ${attempt}`;
    const candidates: string[] = [];
    let collision = false;
    for (let i = 1; i <= count; i += 1) {
      const candidate = joinVaultPath(folder, `${stem}-${formatPartIndex(i, count)}.${safeExt}`);
      if (await vaultPathExists(app, candidate)) {
        collision = true;
        break;
      }
      candidates.push(candidate);
    }
    if (!collision) {
      return candidates;
    }
  }
  throw new Error(`Could not allocate ${count} unique export paths for "${safeBase}".`);
}

/** Write a binary export file (e.g. PNG) via `Vault.createBinary`, creating missing parent folders. */
export async function writeExportBinary(
  app: App,
  vaultPath: string,
  data: Uint8Array<ArrayBuffer>,
): Promise<TFile> {
  const path = safeNormalizePath(vaultPath);
  const folder = parentDir(path);
  if (folder) {
    await ensureVaultFolder(app, folder);
  }
  const buffer = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
    ? data.buffer
    : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  return app.vault.createBinary(path, buffer);
}

/**
 * The only place layout changes are written to a note (docs/DESIGN.md, section 3).
 *
 * If the note is being edited (source or live preview) in some pane, the change goes through that
 * editor as one transaction: unsaved typing is kept and the change can be undone. Otherwise the
 * file is rewritten atomically with vault.process. Either way the target block is validated first
 * and nothing is written on mismatch.
 *
 * A view in reading mode still has an editor, but changing it only updates the hidden buffer: the
 * note is neither saved nor re-rendered (docs/DESIGN.md, section 4). Reading mode therefore
 * writes the file, and Obsidian reloads the view from it.
 *
 * The originating view is used when given, including when the note is open in several panes.
 * Layout gestures and text input use CodeMirror without scrolling to the note's distant cursor.
 * Text input groups as typing; each layout gesture is its own undo step.
 */
export async function writeBlockEdits(
  app: App,
  file: TFile,
  edits: readonly BlockEdit[],
  options: WriteOptions = {},
): Promise<WriteResult> {
  if (edits.length === 0) {
    return { ok: true };
  }
  if (options.view) {
    // A modal may outlive the pane that opened it. Matching text in a different note is not consent
    // to edit that note, and a hidden reading-mode editor does not save its buffer.
    const info = options.view.state.field(editorInfoField, false);
    const card = canvasEditor(app, info?.editor);
    const origin = (card?.file === file && card.view === options.view) || app.workspace.getLeavesOfType("markdown").some((leaf) => leaf.view instanceof MarkdownView
      && leaf.view.file === file && leaf.view.getMode() === "source" && leaf.view.editor === info?.editor);
    if ((info?.file && info.file !== file) || !options.view.dom.isConnected || !origin) {
      return { ok: false, reason: "not-found" };
    }
    const result = writeToView(options.view, edits, options);
    if (result.ok && !options.typing && !Platform.isMobileApp) {
      // Desktop gestures restore keyboard undo. On mobile, focusing the note opens its input UI
      // at the unrelated saved cursor; touch layout controls must leave focus where it is.
      options.view.focus();
    }
    return result;
  }
  if (options.editor) {
    const origin = app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
      .find((view): view is MarkdownView => view instanceof MarkdownView
        && view.file === file && view.getMode() === "source" && view.editor === options.editor);
    const card = canvasEditor(app, options.editor);
    if (card?.file === file) return writeBlockEdits(app, file, edits, { ...options, view: card.view });
    if (!origin) return { ok: false, reason: "not-found" };
    const element = origin.containerEl.querySelector<HTMLElement>(".cm-editor");
    const view = element ? EditorView.findFromDOM(element) : null;
    if (view?.state.field(editorInfoField, false)?.editor === options.editor) {
      return writeToView(view, edits, options);
    }
    if (edits.some(edit => edit.blockId)) return { ok: false, reason: "not-found" };
    return applyEditsToEditor(options.editor, edits, options.readSet);
  }

  // A Canvas file is a JSON container, never a Markdown fallback write target.
  if (file.extension === "canvas") return { ok: false, reason: "not-found" };

  const view = app.workspace.getLeavesOfType("markdown")
    .map((leaf) => leaf.view)
    .find((candidate): candidate is MarkdownView => candidate instanceof MarkdownView
      && candidate.file?.path === file.path
      && candidate.getMode() === "source");
  if (view) {
    return writeBlockEdits(app, file, edits, { ...options, editor: view.editor });
  }
  // Runtime identities are resolved in their originating live buffer, never by file-text search.
  if (edits.some(edit => edit.blockId)) return { ok: false, reason: "not-found" };

  let result: WriteResult = { ok: true };
  await app.vault.process(file, (data) => {
    const applied = applyEditsToText(data, edits, options.readSet);
    result = applied.ok ? { ok: true } : applied;
    return applied.ok ? applied.text : data;
  });
  return result;
}

function writeToView(view: EditorView, edits: readonly BlockEdit[], options: WriteOptions): WriteResult {
  const snapshot = snapshotForState(view.state);
  const bound = bindBlockEdits(edits, snapshot?.text === view.state.doc.toString() ? snapshot.blocks : []);
  return bound.ok ? applyEditsToView(view, bound.edits, options.typing, options.readSet,
    options.finishWrapping && view.state.field(editorLivePreviewField, false), options.pasteScroll) : bound;
}
