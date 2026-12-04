import { MarkdownView, type App, type Editor, type Hotkey, type TFile } from "obsidian";
import { editorOfInfo } from "../editor/editorInfo.ts";
import { canvasEditor, canvasPreviewHosts, type PreviewHost } from "./canvas.ts";
import { metadataSections, type MarkdownSection } from "../markdown/paragraphBreaks.ts";

/** Parse this exact buffer, never the metadata cache of a possibly different saved version. */
export async function parseBufferSections(app: App, text: string, lineCount: number): Promise<MarkdownSection[] | null> {
  const cache = app.metadataCache as unknown as { computeMetadataAsync?: (buffer: ArrayBuffer) => Promise<unknown> };
  if (typeof cache.computeMetadataAsync !== "function") return null;
  try {
    // Obsidian transfers this buffer to its worker; allocate a new one for every request.
    const encoded = new TextEncoder().encode(text);
    const metadata = await cache.computeMetadataAsync(encoded.buffer);
    return metadataSections(metadata, lineCount);
  } catch {
    return null;
  }
}

/**
 * What the plugin reads of Obsidian through interfaces its API does not document, each with a
 * fallback for when they are missing: the settings of Obsidian's editor and the hotkeys of its
 * commands, which a text column's editor follows (docs/DESIGN.md, section 4.2), and the sections of
 * a note's reading view with the heights it has measured for them (section 4.1). These interfaces
 * never write notes or settings; remeasurement only invalidates the renderer's cached heights.
 */

interface VaultConfig {
  getConfig?(key: string): unknown;
}

interface HotkeyManager {
  getHotkeys?(id: string): Hotkey[] | null | undefined;
  getDefaultHotkeys?(id: string): Hotkey[] | null | undefined;
}

/** One of Obsidian's settings, such as autoPairBrackets; `fallback` when it cannot be read. */
export function obsidianSetting<T extends boolean | number | string>(app: App, key: string, fallback: T): T {
  try {
    const value = (app.vault as unknown as VaultConfig).getConfig?.(key);
    return typeof value === typeof fallback ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * The hotkeys of Obsidian's command `id`: the user's own when they have set any (even none), otherwise
 * Obsidian's defaults, otherwise `fallback`.
 */
export function commandHotkeys(app: App, id: string, fallback: readonly Hotkey[]): readonly Hotkey[] {
  try {
    const manager = (app as unknown as { hotkeyManager?: HotkeyManager }).hotkeyManager;
    return manager?.getHotkeys?.(id) ?? manager?.getDefaultHotkeys?.(id) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Whether Obsidian currently has a registered command `id` (e.g. `workspace:export-pdf` on desktop). */
export function hasCommand(app: App, id: string): boolean {
  try {
    const commands = (app as unknown as { commands?: { commands?: Record<string, unknown> } }).commands;
    return Boolean(commands?.commands && id in commands.commands);
  } catch {
    return false;
  }
}

/** Runs Obsidian's command `id`, as its hotkey would; false when it cannot be run. */
export function executeCommand(app: App, id: string): boolean {
  try {
    const commands = (app as unknown as { commands?: { executeCommandById?(id: string): boolean } }).commands;
    return commands?.executeCommandById?.(id) ?? false;
  } catch {
    return false;
  }
}

/** A section of a note's reading view, as Obsidian's renderer keeps it. */
export interface ReadingSection {
  el: HTMLElement;
  /** From its top to the next section's top, as last measured; only when `computed`. */
  height: number;
  computed: boolean;
  /** Whether its content is drawn. */
  rendered: boolean;
  /** False for the sections under a folded heading. */
  shown?: boolean;
}

/** The sections of a note's reading view, and the element that holds those in the page. */
export interface ReadingSections {
  sections: readonly ReadingSection[];
  sizer: HTMLElement;
}

interface Renderer {
  sections?: unknown;
  sizerEl?: unknown;
  queueRender?: unknown;
  onListCollapseClick?: unknown;
  applyScroll?: unknown;
  renderExtraMinPx?: unknown;
  lastText?: unknown;
}

/** The exact source that produced the host's current section list, even in a hidden pane. */
export function readingSectionSource(view: PreviewHost): string | null {
  const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
  return typeof renderer?.lastText === "string" ? renderer.lastText : null;
}

/** Floating content crosses native section boundaries; keep its anchors in the reading DOM. */
export function keepReadingFlow(view: PreviewHost): () => void {
  const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
  if (!renderer || typeof renderer.renderExtraMinPx !== "number") return () => {};
  const previous = renderer.renderExtraMinPx;
  renderer.renderExtraMinPx = Number.POSITIVE_INFINITY;
  if (typeof renderer.queueRender === "function") (renderer as { queueRender(): void }).queueRender();
  return () => {
    renderer.renderExtraMinPx = previous;
    if (typeof renderer.queueRender === "function") (renderer as { queueRender(): void }).queueRender();
  };
}

/** Try the current renderer now; do not enqueue a delayed scroll that could outlive user input. */
export function scrollReadingToLine(view: MarkdownView, line: number): boolean {
  const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
  return typeof renderer?.applyScroll === "function"
    && (renderer as { applyScroll(line: number): boolean }).applyScroll(line);
}

/** Finish a native mode-scroll restore in the same call, before its animation frame can paint. */
export function afterReadingScroll(view: MarkdownView, settled: () => void): () => void {
  const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
  if (typeof renderer?.applyScroll !== "function") return () => {};
  const original = renderer.applyScroll as (line: number) => boolean;
  const apply = function(this: Renderer, line: number): boolean {
    const result = original.call(this, line);
    settled();
    return result;
  };
  renderer.applyScroll = apply;
  return () => { if (renderer.applyScroll === apply) renderer.applyScroll = original; };
}

/** Reuse the host's list-fold transaction after a list paragraph gains a flow wrapper. */
export function collapseReadingList(app: App, section: HTMLElement, event: MouseEvent, indicator: HTMLElement): void {
  const found = rendererOf(app, section);
  if (found && typeof found.renderer.onListCollapseClick === "function") {
    (found.renderer as { onListCollapseClick(event: MouseEvent, indicator: HTMLElement): void }).onListCollapseClick(event, indicator);
  }
}

/** File ownership comes from the exact editor pane when editorInfoField omits its file. */
export function fileOfEditor(app: App, editor: Editor | undefined): TFile | null {
  if (!editor) return null;
  for (const leaf of app.workspace.getLeavesOfType("markdown")) {
    const view = leaf.view;
    if (view instanceof MarkdownView && view.getMode() === "source" && editorOfInfo(view) === editor) return view.file;
  }
  return canvasEditor(app, editor, false)?.file ?? null;
}

/** Uses section ownership, including detached sections being processed by the renderer. */
export function readingViewOfSection(app: App, el: HTMLElement): PreviewHost | null {
  const views: PreviewHost[] = [...app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
    .filter((view): view is MarkdownView => view instanceof MarkdownView), ...canvasPreviewHosts(app)];
  for (const view of views) {
    if (view.getMode() !== "preview") continue;
    if (view.containerEl.contains(el)) return view;
    const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
    if (Array.isArray(renderer?.sections) && renderer.sections.some(section => isSection(section) && section.el === el)) return view;
  }
  return null;
}

/**
 * The sections of the reading view that has `el` among its sections, with what Obsidian's renderer
 * knows of them: which are drawn, and how high it measured them. Null when no reading view has it,
 * or when the renderer is not what this plugin knows (it may change with Obsidian).
 */
export function readingSections(app: App, el: HTMLElement): ReadingSections | null {
  try {
    const found = rendererOf(app, el);
    if (!found) {
      return null;
    }
    const { sections } = found;
    const sizer = found.renderer.sizerEl;
    return isElement(sizer) && sections.every(isSection) ? { sections, sizer } : null;
  } catch {
    return null;
  }
}

/** A coordinator already knows the pane: do not search the section list again for each element. */
export function readingSectionsOfView(view: PreviewHost): ReadingSections | null {
  const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
  const sections = renderer?.sections;
  return Array.isArray(sections) && sections.every(isSection) && isElement(renderer?.sizerEl)
    ? { sections, sizer: renderer.sizerEl } : null;
}

/**
 * Has Obsidian measure the sections from `from` to `to` of the reading view that has `el` among its
 * sections again, as it does with all of them when the page changes width. False when its renderer
 * is not what this plugin knows.
 */
export function remeasureSections(app: App, el: HTMLElement, from: number, to: number): boolean {
  try {
    const found = rendererOf(app, el);
    if (!found || typeof found.renderer.queueRender !== "function") {
      return false;
    }
    for (const section of found.sections.slice(from, to + 1)) {
      const item = section as { resetCompute?: unknown } | null;
      if (item && typeof item.resetCompute === "function") {
        (item as { resetCompute: () => void }).resetCompute();
      }
    }
    (found.renderer as { queueRender: () => void }).queueRender();
    return true;
  } catch {
    return false;
  }
}

/** The renderer of the reading view that has `el` among its sections. */
function rendererOf(app: App, el: HTMLElement): { renderer: Renderer; sections: unknown[] } | null {
  const views: PreviewHost[] = [...app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
    .filter((view): view is MarkdownView => view instanceof MarkdownView), ...canvasPreviewHosts(app)];
  for (const view of views) {
    const renderer = (view.previewMode as unknown as { renderer?: Renderer }).renderer;
    const sections = renderer?.sections;
    if (renderer && Array.isArray(sections) && sections.some((section) => isSection(section) && section.el === el)) {
      return { renderer, sections };
    }
  }
  return null;
}

function isElement(value: unknown): value is HTMLElement {
  return typeof value === "object" && value !== null && "instanceOf" in value && (value as Node).instanceOf(HTMLElement);
}

function isSection(value: unknown): value is ReadingSection {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const section = value as Partial<Record<keyof ReadingSection, unknown>>;
  return isElement(section.el) && typeof section.height === "number" && typeof section.computed === "boolean" && typeof section.rendered === "boolean";
}
