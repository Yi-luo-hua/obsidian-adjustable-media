import { Component, editorInfoField, editorLivePreviewField, type App } from "obsidian";
import { Prec, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Range, type SelectionRange, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";

import { editorOfInfo } from "../editor/editorInfo.ts";
import { blockWrap, hasTextColumns, isDrawable, type TextSide, type V2Block } from "../format/v2.ts";
import { blockIdentity } from "../layout/blockIdentity.ts";
import { cursorBlocks } from "../layout/cursorHighlight.ts";
import { isEditable } from "../layout/edits.ts";
import { documentSnapshot, editorDocumentOrigin, rememberDocumentSnapshot, snapshotForState, type BlockRef, type DocumentSnapshot } from "../layout/documentSnapshot.ts";
import { changesMayAdd } from "../layout/changeScan.ts";
import { effectiveWrapSkips } from "../layout/floatOrder.ts";
import { PaneMeasurements, ViewProjection } from "../layout/viewProjection.ts";
import { modelFromBlock, onlySizingDiffers } from "../layout/model.ts";
import { mayHaveRefs } from "../markdown/crossref.ts";
import { estimateParagraphSpacing, hostParagraphBreaks, provisionalParagraphBreaks, type MarkdownSection, type ParagraphBreak, type ParagraphSpacing } from "../markdown/paragraphBreaks.ts";
import { ParagraphParser } from "../markdown/paragraphParser.ts";
import { setUpBlockMove } from "./blockDrag.ts";
import { refContextOf, type RefContext } from "./crossrefView.ts";
import { attachInteractions, refreshSizingHandles, type LayoutContext } from "./interactions.ts";
import { applySizing, drawnSignature, layoutIsRendered, renderLayout } from "./layoutView.ts";
import { layoutHistory } from "./layoutHistory.ts";
import { blockWarning, t } from "./messages.ts";
import { isEditingText, keepWhileEditing, startTextEdit, stopTextEdit, type TextEditHost } from "./textEditing.ts";
import { refreshWrapMedia, resetWrapGaps, wrapGuard, wrapMeasurementsReady, type WrapAnchor } from "./wrapGuard.ts";
import { watchEnvironment } from "./viewEnvironment.ts";
import { fileOfEditor, parseBufferSections } from "./obsidianInternals.ts";
import { eventElement } from "./windows.ts";
import { guardWidgetWhitespace } from "./widgetWhitespace.ts";
import { nativeListHanging } from "./hangingIndent.ts";

/** The pane's environment as viewEnvironment.ts reads it: width, fonts and page classes that change layout. */
export const setEnvironment = StateEffect.define<string>();
/** Results are owned by an exact pane snapshot, including its buffer and source revision. */
export const setParagraphSections = StateEffect.define<{ snapshot: DocumentSnapshot; sections: MarkdownSection[] | null }>();
export const setLayoutSelectionDrag = StateEffect.define<boolean>();
/** The environment of a pane before its first reading (viewEnvironment.ts). */
const PENDING_ENVIRONMENT = "pending";
/** How every layout block opens; a note without it has no layouts. */
const OPENING = "<!-- vml";

interface HighlightState { cursorOnly: boolean; focused: boolean; columnId: string | null }
export const setLayoutHighlight = StateEffect.define<HighlightState>();
const highlightField = StateField.define<HighlightState>({
  create: () => ({ cursorOnly: true, focused: false, columnId: null }),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setLayoutHighlight)) return effect.value;
    return value;
  },
  provide: self => EditorView.editorAttributes.from(self, (value): Record<string, string> => value.cursorOnly ? { class: "vml-cursor-highlights" } : {}),
});
const highlightRefreshers = new Set<() => void>();
const widgetHighlighters = new WeakMap<EditorView, (el: HTMLElement) => void>();
const projectionMeasures = new WeakMap<EditorView, () => void>();

/** Update open panes without rebuilding their widgets or interrupting column composition. */
export function refreshLayoutHighlights(): void { for (const refresh of highlightRefreshers) refresh(); }

const openViews = new Set<EditorView>();
const layoutSettingsChanged = StateEffect.define<void>();

/** Draws the layouts of open panes again, after a setting they are drawn with changed. */
export function redrawLayouts(): void {
  for (const view of openViews) view.dispatch({ effects: layoutSettingsChanged.of(undefined) });
}

function markHighlightWidget(el: HTMLElement, view: EditorView, block: V2Block): void {
  const id = blockIdentity(block);
  if (id !== undefined) el.dataset.vmlBlockId = id;
  widgetHighlighters.get(view)?.(el);
}

function highlightedBlocks(state: EditorState, placedCursor: boolean): Set<string> {
  const highlight = state.field(highlightField);
  const snapshot = snapshotForState(state);
  return cursorBlocks(snapshot?.blocks.map(ref => ({ id: ref.id,
    from: state.doc.line(ref.block.openLine + 1).from, to: state.doc.line(ref.block.closeLine + 1).to })) ?? [],
  state.selection.ranges, placedCursor, highlight.focused, highlight.columnId);
}

interface Measurements {
  heights: PaneMeasurements<number>;
  environmentEpoch: number;
  environmentSpec: string;
}

interface LivePreviewState extends Parsed {
  decorations: DecorationSet;
  /** Wrapped layouts drawn as widgets. */
  anchors: WrapAnchor[];
  /** Whether any layout of the note wraps text, drawn or showing its source. */
  hasWraps: boolean;
  /**
   * Whether the user put the cursor where it is: clicked, pressed a key or typed. A note opens with
   * its cursor at its very start, where it touches a layout written first; that cursor shows no source.
   */
  placedCursor: boolean;
  dragSelection: { ranges: readonly SelectionRange[]; placedCursor: boolean } | null;
}

interface Parsed extends Measurements {
  buffer: object | undefined;
  snapshot: DocumentSnapshot | null;
  blocks: V2Block[];
  lines: string[];
  /** Each block's spacer skip, found once per parse: cursor moves redraw decorations, not these. */
  skips: Array<number | null>;
  /** Current spacing and the local estimate from the same document revision. */
  breaks: ParagraphBreak[];
  spacing: ParagraphSpacing;
  refs: RefContext | undefined;
}

/**
 * Live preview. Each v2 block is replaced with its rendered layout; while the cursor or a selection
 * touches the block, its source shows again (docs/DESIGN.md, section 4). A mouse drag keeps the
 * previous layout geometry until release. The note is parsed only when it changes.
 *
 * An editor showing a note with editable layouts gets the class `vml-has-layouts`: images outside
 * the layouts can then be dragged into them, and show a grab cursor. One showing a note with
 * wrapped layouts gets `vml-has-wraps`, which lets the note's lines wrap around them.
 */
export function livePreviewExtension(app: App, keepLayoutHighlight: () => boolean = () => false): Extension {
  const field = StateField.define<LivePreviewState>({
    create: (state) => withDecorations(app, state, parse(app, state), false),
    update(value, tr) {
      const modeChanged = tr.startState.field(editorLivePreviewField, false) !== tr.state.field(editorLivePreviewField, false);
      const info = tr.state.field(editorInfoField, false);
      const buffer = editorOfInfo(info);
      const origin = editorDocumentOrigin(info?.file ?? fileOfEditor(app, buffer), buffer, value.snapshot?.origin);
      const bufferChanged = value.snapshot !== null && value.buffer !== buffer;
      const originChanged = value.snapshot !== null && (value.snapshot.origin.file !== origin.file || value.snapshot.origin.path !== origin.path || bufferChanged);
      const environment = tr.effects.find(effect => effect.is(setEnvironment));
      let measurements: Measurements = { heights: value.heights, environmentEpoch: value.environmentEpoch, environmentSpec: value.environmentSpec };
      if (environment) {
        // The pane's first reading only names the environment its layouts were drawn and measured in:
        // starting a new one would draw every layout again as soon as the note opens.
        const first = value.environmentSpec === PENDING_ENVIRONMENT;
        if (!first) value.heights.environmentChanged();
        measurements = { heights: value.heights, environmentEpoch: value.environmentEpoch + (first ? 0 : 1), environmentSpec: environment.value };
      }
      if (originChanged) value.heights.environmentChanged();
      // A note without layouts stays without them unless the change wrote an opening comment: reading
      // the whole note on each keystroke of every note is left for notes that have some.
      const stillWithout = tr.docChanged && !modeChanged && !originChanged && !environment && value.snapshot === null
        && !changesMayAdd(tr.state.doc, tr.changes, (text) => text.includes(OPENING), OPENING.length);
      if (stillWithout) {
        rememberDocumentSnapshot(tr.state, null);
        return value;
      }
      // Another note in the editor opens with a cursor nobody put there; one set by code (Obsidian
      // restoring where a note was left) was not put by the user either.
      const placedCursor = originChanged ? false : tr.selection ? userPlaced(tr) : value.placedCursor || (tr.docChanged && userPlaced(tr));
      if (tr.docChanged || modeChanged || originChanged) {
        const parsed = parse(app, tr.state, bufferChanged ? null : value.snapshot, tr.changes);
        if (!modeChanged && !originChanged && parsed.blocks.some(isDrawable)) {
          parsed.breaks = provisionalParagraphBreaks(tr, value.breaks, value.spacing, parsed.spacing);
        }
        return withDecorations(app, tr.state, { ...parsed, ...measurements }, placedCursor);
      }
      let dragSelection = value.dragSelection;
      const drag = tr.effects.find(effect => effect.is(setLayoutSelectionDrag));
      if (drag) {
        dragSelection = drag.value ? { ranges: tr.startState.selection.ranges, placedCursor: value.placedCursor } : null;
      } else if (tr.selection && !tr.isUserEvent("select.pointer")) {
        dragSelection = null;
      }
      const paragraphs = tr.effects.find(effect => effect.is(setParagraphSections));
      if (paragraphs?.is(setParagraphSections) && paragraphs.value.snapshot === value.snapshot) {
        const { sections } = paragraphs.value;
        const breaks = sections ? hostParagraphBreaks(value.lines, breakBlocks(value.blocks), sections) : value.spacing.breaks;
        return withDecorations(app, tr.state, { ...value, ...measurements, breaks }, placedCursor, dragSelection);
      }
      if (tr.selection || environment || dragSelection !== value.dragSelection || placedCursor !== value.placedCursor
        || tr.effects.some(effect => effect.is(setLayoutHighlight) || effect.is(layoutSettingsChanged))) {
        return withDecorations(app, tr.state, { ...value, ...measurements }, placedCursor, dragSelection);
      }
      rememberDocumentSnapshot(tr.state, value.snapshot);
      return value;
    },
    provide: (self) => [
      EditorView.decorations.from(self, (value) => value.decorations),
      EditorView.editorAttributes.from(self, (value): Record<string, string> => {
        const classes = [value.blocks.some(isEditable) ? "vml-has-layouts" : "", value.hasWraps ? "vml-has-wraps" : ""].filter(Boolean);
        return classes.length > 0 ? { class: classes.join(" ") } : {};
      }),
    ],
  });
  const standInPlace = (view: EditorView, anchor: WrapAnchor, path: string): string => {
    const pane = view.state.field(field);
    return `${path}\n${pane.heights.key(anchor.id ?? anchor.key, 0, `${anchor.numbers}\n${anchor.skip}`, "proxy")}`;
  };
  return [
    highlightField.init(() => ({ cursorOnly: !keepLayoutHighlight(), focused: false, columnId: null })),
    layoutHistory(),
    Prec.high(field),
    layoutSelectionDrag(field),
    nativeListHanging(view => view.state.field(field).blocks.some(isDrawable)),
    ViewPlugin.define(view => {
      let destroyed = false;
      let queued = false;
      const paint = (el: HTMLElement, active = highlightedBlocks(view.state, view.state.field(field).placedCursor)): void => {
        el.toggleClass("vml-cursor-in-block", active.has(el.dataset.vmlBlockId ?? ""));
      };
      widgetHighlighters.set(view, paint);
      const refresh = (): void => {
        if (queued || destroyed) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (destroyed) return;
          const doc = view.dom.doc;
          const focused = doc.hasFocus() && view.dom.contains(doc.activeElement)
            && editorOfInfo(app.workspace.activeEditor) === editorOfInfo(view.state.field(editorInfoField, false));
          const column = focused ? doc.activeElement?.closest<HTMLElement>(".vml-text-editor") : null;
          const columnId = column?.closest<HTMLElement>("[data-vml-block-id]")?.dataset.vmlBlockId ?? null;
          const next = { cursorOnly: !keepLayoutHighlight(), focused, columnId };
          const current = view.state.field(highlightField);
          if (current.cursorOnly !== next.cursorOnly || current.focused !== focused || current.columnId !== columnId) {
            view.dispatch({ effects: setLayoutHighlight.of(next) });
          }
          const active = highlightedBlocks(view.state, view.state.field(field).placedCursor);
          for (const el of Array.from(view.dom.querySelectorAll<HTMLElement>("[data-vml-block-id]"))) paint(el, active);
        });
      };
      highlightRefreshers.add(refresh);
      openViews.add(view);
      view.dom.doc.addEventListener("focusin", refresh);
      view.dom.doc.addEventListener("focusout", refresh);
      view.dom.win.addEventListener("focus", refresh);
      view.dom.win.addEventListener("blur", refresh);
      const leafChange = app.workspace.on("active-leaf-change", refresh);
      refresh();
      return { update: refresh, destroy() {
        destroyed = true;
        highlightRefreshers.delete(refresh);
        openViews.delete(view);
        widgetHighlighters.delete(view);
        view.dom.doc.removeEventListener("focusin", refresh);
        view.dom.doc.removeEventListener("focusout", refresh);
        view.dom.win.removeEventListener("focus", refresh);
        view.dom.win.removeEventListener("blur", refresh);
        app.workspace.offref(leafChange);
      } };
    }),
    wrapGuard({
      anchors: (state) => state.field(field, false)?.anchors ?? [],
      hasWraps: (state) => state.field(field, false)?.hasWraps ?? false,
      environmentEpoch: (state) => state.field(field, false)?.environmentEpoch ?? 0,
      drawStandIn: (el, view, anchor, sourcePath) => {
        drawWidget(el, view, app, anchor.block, sourcePath, currentRefs(view), null, undefined, anchor.from);
        sizingPlaces.set(el, standInPlace(view, anchor, sourcePath));
      },
      drawMeasurement: (el, view, anchor, sourcePath) => {
        const component = new Component(); component.load(); components.set(el, component);
        renderLayout(el, { app, sourcePath, model: modelFromBlock(anchor.block), effectiveSkip: anchor.skip,
          editable: false, warning: null, component, refs: currentRefs(view), pdfRegions: "measure" });
      },
      keepStandIn: (el, block) => keepWhileEditing(el, block),
      resizeStandIn: (el, anchor, path) => {
        const host = widgetHosts.get(el);
        if (!host || sizingPlaces.get(el) !== standInPlace(host.view, anchor, path) || !updateSizingWidget(el, anchor.block)) return false;
        host.context.position = () => anchor.from;
        return true;
      },
      releaseStandIn: (el) => {
        stopTextEdit(el);
        components.get(el)?.unload();
        components.delete(el);
        widgetHosts.delete(el);
        sizingPlaces.delete(el);
      },
      measurementsChanged: view => projectionMeasures.get(view)?.(),
    }),
    ViewPlugin.define(view => {
      const projection = new ViewProjection();
      const paragraphs = new ParagraphParser<DocumentSnapshot, MarkdownSection[] | null>(
        snapshot => parseBufferSections(app, snapshot.text, snapshot.lines.length),
        (snapshot, sections) => {
          const current = view.state.field(field);
          if (current.snapshot === snapshot && (sections || current.breaks !== current.spacing.breaks)) {
            view.dispatch({ effects: setParagraphSections.of({ snapshot, sections }) });
          }
        }, view.contentDOM.win);
      const parseParagraphs = (): void => {
        const value = view.state.field(field);
        paragraphs.request(value.blocks.some(isDrawable) ? value.snapshot : null);
      };
      let destroyed = false;
      let epoch = -1;
      const measure = (): void => {
        const value = view.state.field(field);
        if (!value.snapshot) { projection.clear(); return; }
        projection.request(value.snapshot);
        projection.observeHost(view.state.doc.toString());
        if (epoch !== value.environmentEpoch) { epoch = value.environmentEpoch; projection.environmentChanged(); }
        projection.viewportChanged([{ from: view.viewport.from, to: view.viewport.to }]);
        const token = projection.token()!;
        view.requestMeasure({ key: projection, read: () => {
          if (destroyed || !projection.accepts(token) || !view.contentDOM.isConnected) return null;
          const coverage = [{ from: view.viewport.from, to: view.viewport.to }];
          const media = Array.from(view.contentDOM.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video"));
          const ready = media.every(item => item.instanceOf(HTMLImageElement) ? item.complete : item.readyState > 0)
            && Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".vml-layout")).every(layoutIsRendered);
          return { coverage, measured: ready && view.contentDOM.clientWidth > 0 && view.contentDOM.doc.fonts.status === "loaded" };
        }, write: result => {
          if (!result || !projection.installed(token, result.coverage)) return;
          if (result.measured && wrapMeasurementsReady(view)) projection.measured(token, result.coverage);
          else projection.measurementPending(token);
        } });
      };
      projectionMeasures.set(view, measure);
      const stop = watchEnvironment(view.contentDOM, spec => {
        const current = view.state.field(field).environmentSpec;
        if (destroyed || spec === current) return;
        // Wrap gaps measured before the first reading belong to this same environment.
        const effects = current === PENDING_ENVIRONMENT ? [setEnvironment.of(spec)] : [setEnvironment.of(spec), resetWrapGaps.of(null)];
        queueMicrotask(() => { if (!destroyed) view.dispatch({ effects }); });
      }, () => { refreshWrapMedia(view); measure(); }, () => { refreshWrapMedia(view); measure(); });
      measure();
      parseParagraphs();
      return { update(update) {
        const sourceChanged = update.startState.field(field).snapshot !== update.state.field(field).snapshot;
        if (sourceChanged) parseParagraphs();
        if (sourceChanged || update.docChanged || update.viewportChanged || update.geometryChanged || update.transactions.some(tr => tr.effects.some(effect => effect.is(setEnvironment)))) measure();
      }, destroy() { destroyed = true; projectionMeasures.delete(view); paragraphs.dispose(); stop(); projection.dispose(); } };
    }),
  ];
}

function layoutSelectionDrag(field: StateField<LivePreviewState>): Extension {
  return ViewPlugin.define(view => {
    let stop: (() => void) | undefined;
    const finish = (): void => {
      stop?.();
      stop = undefined;
      if (view.state.field(field).dragSelection) view.dispatch({ effects: setLayoutSelectionDrag.of(false) });
    };
    return {
      start(event: MouseEvent): void {
        if (event.button !== 0 || !view.state.field(field).blocks.some(isDrawable)) return;
        finish();
        const doc = view.contentDOM.doc;
        const win = view.contentDOM.win;
        let moved = false;
        const move = (event: MouseEvent): void => {
          if ((event.buttons & 1) === 0) {
            finish();
          } else if (!moved) {
            // Showing source before the drag ends changes which position the pointer hits.
            moved = true;
            view.dispatch({ effects: setLayoutSelectionDrag.of(true) });
          }
        };
        const release = (event: MouseEvent): void => { if (event.button === 0) finish(); };
        doc.addEventListener("mousemove", move, true);
        doc.addEventListener("dragstart", finish, true);
        // CodeMirror completes its selection on the document's mouseup before it reaches the window.
        win.addEventListener("mouseup", release);
        win.addEventListener("blur", finish);
        stop = () => {
          doc.removeEventListener("mousemove", move, true);
          doc.removeEventListener("dragstart", finish, true);
          win.removeEventListener("mouseup", release);
          win.removeEventListener("blur", finish);
        };
      },
      destroy() { stop?.(); },
    };
  }, { eventObservers: { mousedown(event) { this.start(event); } } });
}

const emptySpacing: ParagraphSpacing = { breaks: [], structure: [] };

function parse(app: App, state: EditorState, previous: DocumentSnapshot | null = null, changes?: ChangeDesc): Parsed {
  const measurements = { heights: new PaneMeasurements<number>(), environmentEpoch: 0, environmentSpec: PENDING_ENVIRONMENT };
  const buffer = editorOfInfo(state.field(editorInfoField, false));
  if (!state.field(editorLivePreviewField, false)) {
    return { buffer, blocks: [], lines: [], skips: [], breaks: emptySpacing.breaks, spacing: emptySpacing, refs: undefined, snapshot: null, ...measurements };
  }
  // Runs on every change of a note with layouts; one without them is only read in full when a change
  // may have written an opening comment (the field's update).
  const text = state.doc.toString();
  if (!text.includes(OPENING)) {
    return { buffer, blocks: [], lines: [], skips: [], breaks: emptySpacing.breaks, spacing: emptySpacing, refs: undefined, snapshot: null, ...measurements };
  }
  const info = state.field(editorInfoField, false);
  const origin = editorDocumentOrigin(info?.file ?? fileOfEditor(app, buffer), buffer, previous?.origin);
  const snapshot = documentSnapshot(text, origin, previous ?? undefined, changes);
  const blocks = snapshot.blocks.map(ref => ref.block);
  const lines = [...snapshot.lines];
  const spacing = blocks.some(isDrawable) ? estimateParagraphSpacing(lines, breakBlocks(blocks)) : emptySpacing;
  return { buffer, snapshot, blocks, lines, skips: effectiveWrapSkips(lines, blocks), breaks: spacing.breaks, spacing,
    refs: mayHaveRefs(text) ? refContextOf(text) : undefined, ...measurements };
}

function breakBlocks(blocks: readonly V2Block[]): Array<V2Block & { floats: boolean }> {
  return blocks.map(block => ({ ...block, floats: isDrawable(block) && blockWrap(block) !== null }));
}

/** Whether a transaction comes from the user's pointer, keys or typing. */
function userPlaced(tr: Transaction): boolean {
  return ["select", "input", "delete", "move", "undo", "redo"].some((event) => tr.isUserEvent(event));
}

function withDecorations(app: App, state: EditorState, parsed: Parsed, placedCursor: boolean,
  dragSelection: LivePreviewState["dragSelection"] = null): LivePreviewState {
  const { blocks, lines, refs, snapshot, skips } = parsed;
  // The numbering and settings the layouts are drawn with, as their own widgets' keys hold them.
  const numbers = drawnSignature(refs);
  rememberDocumentSnapshot(state, snapshot);
  const ranges: Array<Range<Decoration>> = [];
  const sourcePath = snapshot?.origin.path ?? state.field(editorInfoField, false)?.file?.path ?? "";
  const anchors: WrapAnchor[] = [];
  const active = state.field(highlightField).cursorOnly ? highlightedBlocks(state, placedCursor) : new Set<string>();
  const sourceRanges = dragSelection?.ranges ?? state.selection.ranges;
  const sourceCursorPlaced = dragSelection?.placedCursor ?? placedCursor;
  // A cursor nobody put at the start of the note touches nothing there.
  const touches = (range: SelectionRange, from: number, to: number): boolean => range.from <= to && range.to >= from
    && (sourceCursorPlaced || !range.empty || range.head > 0);
  let hasWraps = false;

  for (const [index, block] of blocks.entries()) {
    if (!isDrawable(block)) {
      continue;
    }
    const from = state.doc.line(block.openLine + 1).from;
    const to = state.doc.line(block.closeLine + 1).to;
    const revealed = sourceRanges.some((range) => touches(range, from, to));
    const wraps = blockWrap(block) !== null;
    const effectiveSkip = skips[index] ?? null;
    const ref = snapshot!.blocks[index];
    const key = `${ref.id}:${ref.contentRevision}`;
    hasWraps ||= wraps;
    if (!revealed) {
      ranges.push(Decoration.replace({ block: true, widget: new LayoutWidget(app, ref, sourcePath, refs, effectiveSkip, parsed, false, blankEdges(lines, block)) }).range(from, to));
      if (wraps) {
        anchors.push({ from, to, key, id: ref.id, skip: effectiveSkip ?? 0, numbers, block });
      }
      continue;
    }

    // Keep a text/media layout at its original position while its source opens below it. Replacing
    // the columns with normal Markdown would move the image below all of the left column's text.
    if (hasTextColumns(block)) {
      ranges.push(Decoration.widget({ block: true, side: -1, widget: new LayoutWidget(app, ref, sourcePath, refs, effectiveSkip, parsed, true, { above: blankEdges(lines, block).above, below: false }) }).range(from));
    }
    // The source shows, with the media Obsidian draws in it as thumbnails.
    for (let line = block.openLine; line <= block.closeLine; line += 1) {
      ranges.push(Decoration.line({ class: active.has(ref.id) ? "vml-source-line vml-source-line--active" : "vml-source-line" }).range(state.doc.line(line + 1).from));
    }
    if (wraps) {
      // The layout floats beside its source, so the text around it keeps its wrap.
      ranges.push(Decoration.widget({ widget: new RevealedWrapWidget(app, block, sourcePath, refs, effectiveSkip), side: -1 }).range(from));
      anchors.push({ from, to: from, key: `${key}:source`, skip: effectiveSkip ?? 0, numbers, block });
    }
  }

  // A single separator blank keeps consecutive floats beside one another. Longer runs explicitly
  // request vertical space and use the same blank-line heights as other layout boundaries.
  const floatGaps = new Set<number>();
  for (let index = 1; index < blocks.length; index += 1) {
    const before = blocks[index - 1];
    const after = blocks[index];
    if (!before || !after || !isDrawable(before) || !isDrawable(after) || blockWrap(before) === null || blockWrap(after) === null) {
      continue;
    }
    if (after.openLine - before.closeLine > 2) continue;
    const gap = state.doc.sliceString(state.doc.line(before.closeLine + 1).to, state.doc.line(after.openLine + 1).from);
    if (gap.trim() !== "" || sourceRanges.some((range) => touches(range, state.doc.line(before.openLine + 1).from, state.doc.line(after.closeLine + 1).to))) {
      continue;
    }
    for (let line = before.closeLine + 1; line < after.openLine; line += 1) {
      ranges.push(Decoration.line({ class: "vml-float-gap" }).range(state.doc.line(line + 1).from));
      floatGaps.add(line);
    }
  }

  // The note's text keeps reading view's paragraph spacing, which is what it lies on there and in the
  // PDF (paragraphBreaks); blank runs anywhere retain each authored line's height.
  for (const { line, kind, size } of parsed.breaks) {
    if (floatGaps.has(line) || line >= state.doc.lines) {
      continue;
    }
    const { from, length } = state.doc.line(line + 1);
    const className = kind === "after" ? "vml-break-after" : length === 0 ? "vml-break vml-break-empty" : "vml-break";
    const cls = className + (size === "rule" ? " vml-break-rule" : "");
    ranges.push(Decoration.line({ class: cls }).range(from));
  }

  return { ...parsed, decorations: Decoration.set(ranges, true), anchors, hasWraps, placedCursor, dragSelection };
}

/** What Obsidian draws for the text beside a layout's media lives as long as the widget's element. */
const components = new WeakMap<HTMLElement, Component>();

/** Whether a blank line lies right above and right below a block. */
interface BlankEdges {
  above: boolean;
  below: boolean;
}

function blankEdges(lines: readonly string[], block: V2Block): BlankEdges {
  return { above: block.openLine === 0 || lines[block.openLine - 1]?.trim() === "", below: lines[block.closeLine + 1]?.trim() === "" };
}

/**
 * In reading view a layout's margin and the paragraph's beside it collapse into one paragraph break.
 * In live preview the layout's spacing is padding of its widget (see styles.css), so it leaves out
 * the side where a blank line already makes that break.
 */
function applyBlankEdges(el: HTMLElement, edges: BlankEdges): void {
  el.toggleClass("vml-live-preview--blank-above", edges.above);
  el.toggleClass("vml-live-preview--blank-below", edges.below);
}

/** What each widget element was drawn for, apart from the blank lines around it. */
const drawnFor = new WeakMap<HTMLElement, string>();
const sizingPlaces = new WeakMap<HTMLElement, string>();
const widgetHosts = new WeakMap<HTMLElement, TextEditHost>();

/** Keep media connected and their playback intact when only the layout's sizing changes. */
function updateSizingWidget(el: HTMLElement, block: V2Block): boolean {
  const host = widgetHosts.get(el);
  if (!host || isEditingText(el) || !isEditable(block) || !isEditable(host.context.block)) return false;
  const next = modelFromBlock(block);
  if (!onlySizingDiffers(host.context.model, next)) return false;
  host.context.block = block;
  host.context.model = next;
  applySizing(host.root, next);
  refreshSizingHandles(host.root, host.context);
  return true;
}

/**
 * The heights layouts were drawn at, by runtime instance and content revision, for
 * CodeMirror to count a layout it has not drawn at the height it will have. Counted by its lines
 * instead, a tall layout of text is far too short: the note's height is off, the note jumps as it
 * scrolls, and a change to the layout, typing in it included, puts it out of the editor's view. The
 * instance stands in for a layout whose text has just changed.
 */
const heightWatchers = new WeakMap<HTMLElement, ResizeObserver>();

/** Records the height of the widget `el` under `keys`, now and whenever it changes. */
function watchHeight(el: HTMLElement, keys: readonly string[], heights: PaneMeasurements<number>, valid: () => boolean): void {
  heightWatchers.get(el)?.disconnect();
  const watcher = new (el.win as Window & typeof window).ResizeObserver(() => {
    if (valid() && el.offsetHeight > 0) for (const key of keys) heights.set(key, el.offsetHeight);
  });
  watcher.observe(el);
  heightWatchers.set(el, watcher);
}

class LayoutWidget extends WidgetType {
  private readonly app: App;
  private readonly block: V2Block;
  private readonly sourcePath: string;
  private readonly refs: RefContext | undefined;
  private readonly effectiveSkip: number | null;
  private readonly key: string;
  private readonly placeKey: string;
  private readonly sourcePreview: boolean;
  private readonly measurements: Measurements;
  private readonly ref: BlockRef;
  private readonly heightKey: string;
  private readonly cacheEpoch: number;
  private readonly edges: BlankEdges;

  constructor(app: App, ref: BlockRef, sourcePath: string, refs: RefContext | undefined,
    effectiveSkip: number | null, measurements: Measurements, sourcePreview = false, edges: BlankEdges = { above: false, below: false }) {
    super();
    this.edges = edges;
    const block = ref.block;
    this.app = app;
    this.block = block;
    this.sourcePath = sourcePath;
    this.refs = refs;
    this.effectiveSkip = effectiveSkip;
    this.sourcePreview = sourcePreview;
    this.measurements = measurements;
    this.cacheEpoch = measurements.heights.environmentEpoch;
    this.ref = ref;
    // New numbers or settings draw the layout again.
    const numbers = drawnSignature(refs);
    // A change of environment draws the layout again through the epoch, which the keys hold.
    const spec = `${numbers}\n${effectiveSkip}`;
    const mode = sourcePreview ? "source" : "live";
    this.heightKey = measurements.heights.key(ref.id, ref.contentRevision, spec, mode);
    this.placeKey = measurements.heights.key(ref.id, 0, spec, mode);
    this.key = `${sourcePath}\n${this.heightKey}\n${block.lines.join("\n")}`;
  }

  override eq(other: LayoutWidget): boolean {
    return other.key === this.key && other.block.openLine === this.block.openLine && other.sourcePreview === this.sourcePreview
      && other.edges.above === this.edges.above && other.edges.below === this.edges.below;
  }

  private get drawnKey(): string {
    return `${this.sourcePreview}\n${this.block.openLine}\n${this.key}`;
  }

  // A wrapped layout's widget is a zero-height anchor; the layout floats out of it.
  override get estimatedHeight(): number {
    if (blockWrap(this.block) !== null) {
      return 0;
    }
    return this.measurements.heights.get(this.heightKey) ?? this.measurements.heights.get(this.placeKey) ?? -1;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = createDiv({ cls: "vml-live-preview" });
    if (this.sourcePreview) {
      const component = new Component();
      component.load();
      components.set(el, component);
      renderLayout(el, { app: this.app, sourcePath: this.sourcePath, model: modelFromBlock(this.block), effectiveSkip: this.effectiveSkip,
        editable: false, warning: blockWarning(this.block), component, refs: this.refs, pdfRegions: "visible" });
    } else {
      drawWidget(el, view, this.app, this.block, this.sourcePath, this.refs, this.effectiveSkip);
    }
    if (blockWrap(this.block) === null) {
      this.watch(el, view);
    }
    applyBlankEdges(el, this.edges);
    markHighlightWidget(el, view, this.block);
    drawnFor.set(el, this.drawnKey);
    sizingPlaces.set(el, `${this.sourcePath}\n${this.placeKey}`);
    return el;
  }

  // While one of its text columns is typed in, the layout keeps its element (textEditing.ts), and
  // its height goes on under the new text. A blank line typed or removed beside it changes only its
  // spacing.
  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    markHighlightWidget(dom, view, this.block);
    if (drawnFor.get(dom) === this.drawnKey) {
      applyBlankEdges(dom, this.edges);
      return true;
    }
    if (!this.sourcePreview && sizingPlaces.get(dom) === `${this.sourcePath}\n${this.placeKey}` && updateSizingWidget(dom, this.block)) {
      applyBlankEdges(dom, this.edges);
      drawnFor.set(dom, this.drawnKey);
      this.watch(dom, view);
      return true;
    }
    if (this.sourcePreview || !keepWhileEditing(dom, this.block)) {
      return false;
    }
    applyBlankEdges(dom, this.edges);
    drawnFor.set(dom, this.drawnKey);
    this.watch(dom, view);
    return true;
  }

  override destroy(dom: HTMLElement): void {
    heightWatchers.get(dom)?.disconnect();
    heightWatchers.delete(dom);
    stopTextEdit(dom);
    components.get(dom)?.unload();
    components.delete(dom);
    widgetHosts.delete(dom);
    sizingPlaces.delete(dom);
  }

  override ignoreEvent(): boolean {
    return true;
  }

  private watch(el: HTMLElement, view: EditorView): void {
    watchHeight(el, [this.heightKey, this.placeKey], this.measurements.heights, () => {
      const current = snapshotForState(view.state)?.blocks.find(ref => ref.id === this.ref.id);
      return el.isConnected && this.cacheEpoch === this.measurements.heights.environmentEpoch && current?.contentRevision === this.ref.contentRevision;
    });
  }
}

/**
 * Draws a layout's widget into `el`, in place of what was there. With `side`, that side shows a text
 * column even without text, for its first line to be typed in. A stand-in for a float whose anchor is
 * not drawn (wrapGuard.ts) gives where the block starts, `standIn`: its element is elsewhere.
 */
function drawWidget(
  el: HTMLElement,
  view: EditorView,
  app: App,
  block: V2Block,
  sourcePath: string,
  refs: RefContext | undefined,
  effectiveSkip: number | null,
  side?: TextSide,
  standIn?: number,
): TextEditHost {
  components.get(el)?.unload();
  el.empty();
  const model = modelFromBlock(block);
  if (side === "left" && model.text.left === null) {
    model.text = { ...model.text, left: "" };
  } else if (side === "right" && model.text.right === null) {
    model.text = { ...model.text, right: "" };
  }
  el.toggleClass("vml-live-preview--wrap", model.wrap !== null);
  const component = new Component();
  component.load();
  components.set(el, component);
  const root = renderLayout(el, { app, sourcePath, model, effectiveSkip, editable: isEditable(block), warning: blockWarning(block),
    component, refs, pdfRegions: "visible" });
  markHighlightWidget(el, view, block);
  // Resolved when asked: the block may have moved since the widget was drawn.
  const position = (): number => standIn ?? view.posAtDOM(el);
  const context: LayoutContext & { position: () => number } = { app, sourcePath, block, model, view, editor: editorOfInfo(view.state.field(editorInfoField, false)), position };
  const host: TextEditHost = {
    el,
    root,
    app,
    sourcePath,
    context,
    editor: editorOfInfo(view.state.field(editorInfoField, false)),
    view,
    // Drawn again from the note as it is now, numbers included.
    redraw: (next, editing) => drawWidget(el, view, app, next, sourcePath, currentRefs(view), effectiveSkip, editing,
      standIn === undefined ? undefined : context.position()),
  };
  if (isEditable(block)) {
    context.editText = (editing) => startTextEdit(host, editing, null);
  }
  const editSource = () => {
    view.dispatch({ selection: { anchor: context.position() }, scrollIntoView: standIn !== undefined, userEvent: "select" });
    view.focus();
  };
  context.editSource = editSource;
  attachInteractions(root, context);
  if (isEditable(block)) {
    setUpBlockMove(root, context);
  }
  guardWidgetWhitespace(el);
  setUpText(host);

  // On the media, where it hides none of the text beside them.
  const buttonHost = root.querySelector<HTMLElement>(":scope > .vml-layout__media") ?? root;
  const button = buttonHost.createEl("button", { cls: "vml-edit-source", text: t("editSource") });
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    editSource();
  });
  widgetHosts.set(el, host);
  return host;
}

/**
 * A click on editable text beside a layout's media types it right in the layout (textEditing.ts).
 * Read-only columns stay selectable; source editing is an explicit menu action. Links in the text are
 * Obsidian's and open as anywhere else, and selecting some of the text to copy it changes nothing.
 */
function setUpText(host: TextEditHost): void {
  const { block } = host.context;
  for (const textEl of Array.from(host.root.querySelectorAll<HTMLElement>(":scope > .vml-layout__text"))) {
    const side: TextSide = textEl.dataset.side === "left" ? "left" : "right";
    // Rendered text can own a native selection without focusing the outer note editor.
    if (isEditable(block)) textEl.tabIndex = -1;
    textEl.addEventListener("mousedown", (event) => {
      // Keep the current column focused until click opens the next one. Letting the browser focus
      // the outer editor here imports its DOM selection and reveals the target's source first.
      if (isEditable(block) && event.button === 0 && !event.shiftKey
        && !eventElement(event)?.closest("a, button, input, textarea, select, .vml-text-editor, .vml-handle")
        && host.el.doc.activeElement?.closest(".vml-text-editor")) {
        event.preventDefault();
      }
    });
    textEl.addEventListener("click", (event) => {
      if (eventElement(event)?.closest("a, button, input, textarea, select, .vml-text-editor, .vml-handle")) {
        return;
      }
      if (!(host.el.doc.getSelection()?.isCollapsed ?? true)) {
        return;
      }
      event.preventDefault();
      if (isEditable(block)) {
        startTextEdit(host, side, { x: event.clientX, y: event.clientY });
        return;
      }
    });
  }
}

/**
 * While a wrapped layout's source shows, the layout floats beside it, for display only. Its text and
 * captions are drawn too: a box of text drawn empty would leave the note's text nothing to wrap
 * around, and the note would jump each time the cursor went in and out of the box.
 */
class RevealedWrapWidget extends WidgetType {
  private readonly app: App;
  private readonly block: V2Block;
  private readonly sourcePath: string;
  private readonly refs: RefContext | undefined;
  private readonly effectiveSkip: number | null;
  private readonly key: string;

  constructor(app: App, block: V2Block, sourcePath: string, refs: RefContext | undefined, effectiveSkip: number | null) {
    super();
    this.app = app;
    this.block = block;
    this.sourcePath = sourcePath;
    this.refs = refs;
    this.effectiveSkip = effectiveSkip;
    // New numbers or settings draw the layout again.
    const numbers = drawnSignature(refs);
    this.key = `${blockIdentity(block)}\n${sourcePath}\n${effectiveSkip}\n${numbers}\n${block.lines.join("\n")}`;
  }

  override eq(other: RevealedWrapWidget): boolean {
    return other.key === this.key;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = createSpan({ cls: "vml-wrap-reveal vml-live-preview vml-live-preview--wrap" });
    const component = new Component();
    component.load();
    components.set(el, component);
    renderLayout(el, { app: this.app, sourcePath: this.sourcePath, model: modelFromBlock(this.block),
      effectiveSkip: this.effectiveSkip, editable: false, warning: null, component, refs: this.refs, pdfRegions: "visible" });
    markHighlightWidget(el, view, this.block);
    return el;
  }

  override destroy(dom: HTMLElement): void {
    components.get(dom)?.unload();
    components.delete(dom);
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function currentRefs(view: EditorView): RefContext | undefined {
  const text = view.state.doc.toString();
  return mayHaveRefs(text) ? refContextOf(text) : undefined;
}
