/** Zero-based source position (UTF-16 code units, matching Obsidian EditorPosition). */
export interface ExportPoint {
  readonly line: number;
  readonly ch: number;
}

/** Half-open selection range [from, to) within `source`; reversed endpoints are normalized. */
export interface ExportRange {
  readonly from: ExportPoint;
  readonly to: ExportPoint;
}

/** Block-reference anchor (e.g. Better Export PDF `^blockid`), inclusive 0-based lines in `source`. */
export interface ExportBlockAnchor {
  /** Block identifier without leading `^`. */
  readonly id: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** `continuous`: unpaginated static canvas (PNG/long-image); `paged`: PDF pagination downgrade & breaks. */
export type StaticExportMode = "continuous" | "paged";

export interface StaticExportRequest {
  /** Exact Markdown snapshot (never re-read from disk by the export core). */
  readonly source: string;
  /** Optional selection slice inside `source`. Omitted = whole note (leading YAML frontmatter stripped). */
  readonly range?: ExportRange;
  /** Optional full-note source used solely to build crossref numbering when `source` is already a fragment. */
  readonly refSource?: string;
  /** Vault-relative note path for resolving relative attachments/embeds. */
  readonly sourcePath: string;
  /** Mounted container with non-zero width; core appends and owns one child root without touching siblings. */
  readonly container: HTMLElement;
  readonly mode: StaticExportMode;
  readonly anchors?: readonly ExportBlockAnchor[];
  readonly signal?: AbortSignal;
  /** Overall wait deadline in ms for async Markdown/diagrams/media/fonts (default: 15000). */
  readonly timeoutMs?: number;
  /** Wait for decoded video current frame (`readyState >= 2`) instead of metadata only (used by PNG capture). */
  readonly waitForVideoFrames?: boolean;
  /** Render live web embeds (`<iframe>` and native Markdown web embeds) instead of offline link cards. */
  readonly renderWebEmbeds?: boolean;
}

export interface StaticExportHandle {
  /**
   * Resolves once Markdown, layouts, media/fonts, sizing, float-adjacent list wrapping, and (in `paged`)
   * pagination have settled. Rejects on invalid input/container, render failure, abort, or pre-settlement dispose.
   */
  readonly ready: Promise<void>;
  /** Idempotent cleanup: removes owned `.vml-static-content` root, unloads child, clears timers/observers/lists. */
  dispose(): void;
}

export interface ExportApiV1 {
  readonly version: 1;
  render(request: StaticExportRequest): StaticExportHandle;
}

export interface AdjustableMediaApi {
  readonly exportV1: ExportApiV1;
}
