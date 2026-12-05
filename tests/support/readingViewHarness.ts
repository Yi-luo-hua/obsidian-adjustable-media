import { mockedModule } from "./mockedModule.ts";

import * as format from "../../src/format/v2.ts";
import * as snapshots from "../../src/layout/documentSnapshot.ts";
import * as drawn from "../../src/layout/drawn.ts";
import * as floatOrder from "../../src/layout/floatOrder.ts";
import * as model from "../../src/layout/model.ts";
import * as projections from "../../src/layout/viewProjection.ts";
import * as webSections from "../../src/markdown/webSections.ts";
import * as readingSpacing from "../../src/markdown/readingSpacing.ts";

interface ElementStub {
  isConnected: boolean;
  empty(): void;
  toggleClass(name: string, enabled: boolean): void;
  setCssProps(props: Record<string, string>): void;
  onNodeInserted(callback: () => void): () => void;
  querySelectorAll(): never[];
  createDiv(): ElementStub;
  querySelector(selector: string): ElementStub | null;
  matches(selector: string): boolean;
}

interface SectionContext {
  sourcePath: string;
  getSectionInfo(): { text: string; lineStart: number; lineEnd: number } | null;
  addChild(child: RenderChild): void;
}

type PostProcessor = (el: ElementStub, context: SectionContext) => void;
type Listener = (...args: unknown[]) => void;

class RenderChild {
  cleanups: Array<() => void> = [];
  register(cleanup: () => void): void { this.cleanups.push(cleanup); }
  unload(): void { const cleanups = this.cleanups.splice(0); for (const cleanup of cleanups) cleanup(); }
}

class FileStub { path = "note.md"; }
class ViewStub {}

/** Run the actual adapter; mock only Obsidian and DOM integrations, not source/queue logic. */
export async function readingViewHarness(initialText: string, startup = true, initialDiskText = initialText, kind: "markdown" | "canvas" = "markdown") {
  const file = new FileStub();
  let hostText = initialText;
  let sectionText = initialText;
  let diskText = initialDiskText;
  let rerenders = 0;
  let mode = "preview";
  let altCaptions = false;
  const renders: string[] = [];
  const webRenders: Array<() => void> = [];
  const renderedRows: Array<Array<number | null>> = [];
  const renderedCaptions: Array<Array<string | null>> = [];
  let processor: PostProcessor;
  let onReady: () => void;
  const timers = new Map<number, () => void>();
  const frames = new Map<number, () => void>();
  const elements = new Set<ElementStub>();
  const infos = new Map<ElementStub, { text: string; lineStart: number; lineEnd: number }>();
  const trackedProjections: projections.ViewProjection[] = [];
  class TrackedProjection extends projections.ViewProjection {
    constructor() { super(); trackedProjections.push(this); }
  }
  const sections: Array<{ el: ElementStub; computed: boolean; rendered: boolean }> = [];
  const counts = { observers: 0, environments: 0, scrollListeners: 0, sectionLookups: 0, classWrites: 0, remeasurements: 0, activeWraps: 0 };
  let scroll = (): void => {};
  let mutation = (): void => {};
  class ObserverStub {
    constructor(callback: () => void) { counts.observers++; mutation = callback; }
    observe(): void {} disconnect(): void {}
  }
  let timerId = 0;
  const listeners = new Map<string, Listener>();
  const cleanups: Array<() => void> = [];
  const win = {
    clearTimeout(id: number) { timers.delete(id); },
    cancelAnimationFrame(id: number) { frames.delete(id); },
    requestAnimationFrame(callback: () => void) { frames.set(++timerId, callback); return timerId; },
    setTimeout(callback: () => void) { timers.set(++timerId, callback); return timerId; },
    MutationObserver: ObserverStub,
  };
  const paneClasses = new Set<string>();
  const container = { win, isConnected: true, clientWidth: 720, doc: { fonts: { status: "loaded" } },
    toggleClass(name: string, enabled: boolean) { if (enabled) paneClasses.add(name); else paneClasses.delete(name); },
    removeClass(name: string) { paneClasses.delete(name); },
    querySelector: () => null,
    contains(el: ElementStub) { return elements.has(el); },
    addEventListener(name: string, callback: () => void) { if (name === "scroll") { counts.scrollListeners++; scroll = callback; } },
    removeEventListener() {} };
  const reader = Object.assign(new ViewStub(), { file, containerEl: container,
    editor: { getValue: () => hostText },
    getMode: () => mode, getViewData: () => hostText,
    previewMode: { containerEl: container, rerender() { rerenders++; } } });
  const sourceView = Object.assign(new ViewStub(), { file, getMode: () => "source",
    containerEl: container, previewMode: { containerEl: container },
    editor: { getValue: () => diskText } });
  const leaves = [{ view: reader }];
  const on = (name: string, callback: Listener): void => { listeners.set(name, callback); };
  const app = {
    workspace: { getLeavesOfType: (type: string) => type === "markdown" && kind === "markdown" ? leaves : [], on, onLayoutReady(callback: () => void) { onReady = callback; } },
    vault: { on, cachedRead: () => Promise.resolve(diskText), getAbstractFileByPath: () => reader.file },
    metadataCache: { on },
  };
  const plugin = { app,
    registerMarkdownPostProcessor(callback: PostProcessor) { processor = callback; },
    registerEvent() {}, register(callback: () => void) { cleanups.push(callback); } };
  const modules: Record<string, unknown> = {
    obsidian: { MarkdownView: ViewStub, MarkdownRenderChild: RenderChild, TFile: FileStub,
      MarkdownRenderer: { render: () => new Promise<void>(resolve => webRenders.push(resolve)) } },
    "./canvas.ts": { canvasPreviewHosts: () => kind === "canvas" ? [reader] : [], isCanvasPreview: (view: unknown) => kind === "canvas" && view === reader },
    "../format/v2.ts": format,
    "../markdown/webSections.ts": webSections,
    "../markdown/readingSpacing.ts": readingSpacing,
    "../layout/documentSnapshot.ts": snapshots,
    "../layout/drawn.ts": drawn,
    "../layout/floatOrder.ts": floatOrder,
    "../layout/model.ts": model,
    "../layout/viewProjection.ts": { ...projections, ViewProjection: TrackedProjection },
    "./layoutView.ts": { drawnSignature: () => altCaptions ? " alt" : "", renderLayout(_el: ElementStub, options: { model: model.LayoutModel; rowIndices?: number[] }) {
      const rows = options.rowIndices ?? options.model.rows.map((_row, index) => index);
      renderedRows.push(rows.map(index => options.model.rows[index].height));
      renderedCaptions.push(rows.flatMap(index => options.model.rows[index].items.map(item => model.shownCaption(item, altCaptions))));
      renders.push(rows.flatMap(index => options.model.rows[index].items.map(item => item.embed.raw)).join(" ")); return {};
    }, layoutIsRendered: () => true, layoutRenderState: () => "rendered" },
    "./crossrefView.ts": { refContextOf: () => undefined, numbered: (text: string) => text, markCaptions() {} },
    "./messages.ts": { blockWarning: () => undefined },
    "./noteText.ts": { sectionNoteText: (_app: unknown, _ctx: unknown, info: { text: string }) => info.text },
    "./obsidianInternals.ts": { keepReadingFlow: () => () => {}, obsidianSetting: () => 4, collapseReadingList() {}, readingViewOfSection: () => reader, remeasureSections() { counts.remeasurements++; },
      readingSectionSource: (view: ViewStub) => view === reader ? sectionText : null,
      readingSectionsOfView() { counts.sectionLookups++; return { sections, sizer: container }; } },
    "./readingWrap.ts": { keepWrapped() { counts.activeWraps++; return () => { counts.activeWraps--; }; }, keepWrapsBeside() {}, refreshReadingWrap() {}, refreshReadingMedia() {}, readingMeasurementsReady: () => true, resetReadingMeasurements() {} },
    "./printView.ts": { renderPrintLayouts() {} },
    "./readingLists.ts": { wrapReadingLists: () => () => {} },
    "./readingParagraphs.ts": { alignParagraphWhitespace: () => () => {} },
    "./readingQuotes.ts": { alignReadingQuote: () => () => {} },
    "./viewEnvironment.ts": { watchEnvironment: () => { counts.environments++; return () => {}; } },
  };
  type ReadingViewControls = ReturnType<typeof import("../../src/view/readingView.ts").registerReadingView>;
  const module = await mockedModule<{ registerReadingView(plugin: unknown, showLayoutHighlight: () => boolean): ReadingViewControls }>(
    new URL("../../src/view/readingView.ts", import.meta.url), modules, { crypto });
  const controls = module.registerReadingView(plugin, () => false);
  if (startup) onReady!();
  return {
    get rerenders() { return rerenders; },
    get readingHeld() { return paneClasses.has("vml-rv-waiting-for-render"); },
    get projection() { return trackedProjections.at(-1); },
    renders,
    renderedRows,
    renderedCaptions,
    setAltCaptions(value: boolean) { altCaptions = value; controls.refreshLayouts(); },
    counts,
    async finishWebRender() { webRenders.shift()!(); await new Promise<void>(resolve => setTimeout(resolve, 0)); },
    fileOpened() { listeners.get("file-open")!(); },
    openFile(text: string) {
      reader.file = new FileStub(); sourceView.file = reader.file;
      hostText = text; sectionText = text; diskText = text;
      listeners.get("file-open")!();
    },
    scroll() { scroll(); },
    mutate() { mutation(); },
    layoutChanged() { listeners.get("layout-change")!(); },
    setMode(next: string) { mode = next; listeners.get("layout-change")!(); },
    frame() { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(); },
    setHost(text: string) { hostText = text; for (const info of infos.values()) info.text = text; },
    setSectionSource(text: string) { sectionText = text; },
    editInPane(text: string) {
      hostText = text;
      listeners.get("editor-change")!(reader.editor, reader);
    },
    edit(text: string) {
      diskText = text;
      listeners.get("editor-change")!(sourceView.editor, sourceView);
    },
    async diskChange(text: string) {
      diskText = text;
      listeners.get("modify")!(file);
      await Promise.resolve();
    },
    tick() {
      const callbacks = [...timers.values()]; timers.clear();
      for (const callback of callbacks) callback();
    },
    section(text: string, lineStart = 1, lineEnd = lineStart) {
      let wrapping = false, spaced = false, empties = 0;
      const classes = new Set<string>();
      const cssProps: Record<string, string> = {};
      let infoAvailable = true;
      const children: RenderChild[] = [];
      const inserted = new Set<() => void>();
      const el: ElementStub = { isConnected: true, empty() { empties++; }, querySelectorAll: () => [],
        createDiv: () => ({ ...el, querySelector: () => el }), querySelector: () => null,
        matches: selector => classes.has(selector.slice(1)),
        toggleClass(name, enabled) {
          counts.classWrites++;
          if (name === "vml-rv-wrapping") wrapping = enabled;
          if (name === "vml-rv-spaced") spaced = enabled;
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
        setCssProps(props) { Object.assign(cssProps, props); },
        onNodeInserted(callback) { inserted.add(callback); return () => inserted.delete(callback); } };
      elements.add(el);
      const info = { text, lineStart, lineEnd };
      infos.set(el, info);
      const section = { el, computed: true, rendered: true };
      sections.push(section);
      const process = (sourceText: string): void => {
        info.text = sourceText;
        processor!(el, { sourcePath: file.path, getSectionInfo: () => infoAvailable ? { ...info } : null,
          addChild(child) { children.push(child); } });
      };
      process(text);
      return { get wrapping() { return wrapping; }, get spaced() { return spaced; }, classes, cssProps, get empties() { return empties; }, get watchers() { return inserted.size; },
        reprocess: process,
        move(from: number, to = from) { info.lineStart = from; info.lineEnd = to; },
        setInfoAvailable(available: boolean) { infoAvailable = available; },
        unloadChild(index: number) { for (const cleanup of children[index].cleanups) cleanup(); },
        insert() { for (const callback of [...inserted]) callback(); },
        dispose() {
          el.isConnected = false;
          elements.delete(el);
          sections.splice(sections.indexOf(section), 1);
          for (const child of children) for (const cleanup of child.cleanups) cleanup();
        } };
    },
    dispose() { for (const cleanup of cleanups) cleanup(); },
  };
}
