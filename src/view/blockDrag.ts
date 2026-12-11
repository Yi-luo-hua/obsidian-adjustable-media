import { Notice, setIcon } from "obsidian";
import { EditorView } from "@codemirror/view";

import { findV2Blocks, MAX_WRAP_SKIP, type TextSide, type V2Block } from "../format/v2.ts";
import { blockIdentity, identifyBlock } from "../layout/blockIdentity.ts";
import { isEditable, planDetachTextColumn, planMergeTextAndMedia, planModelEdit, planSwapTextSides } from "../layout/edits.ts";
import { blockMergeDrop, positionOffset, textColumnSwapTarget, wrapZone, wrappedDrop, type BlockMergePlan } from "../layout/geometry.ts";
import { visualWrapSkip } from "../layout/floatOrder.ts";
import { effectiveFrameWidth, effectiveWidth, frameOffset, hasTextColumns, isTextOnly, setFramePosition, setWrap } from "../layout/model.ts";
import { blockForMove, isSamePlace, moveGaps, pickGap, placeAboveEarlierFloats, planPlacement, type GapTop, type Placement } from "../layout/placement.ts";
import { createDragGhost } from "./dragGhost.ts";
import { DRAG_THRESHOLD, commitEdits, layoutContextOf, swallowNextClick, type LayoutContext } from "./interactions.ts";
import { defaultLayoutAlign } from "./layoutView.ts";
import { t } from "./messages.ts";
import { trackPointer } from "./pointer.ts";

/** Near the top or bottom edge of the editor a drag scrolls it, faster the closer it gets. */
const SCROLL_EDGE = 48;
const SCROLL_SPEED = 24;
const MIN_PREVIEW_HEIGHT = 48;
const MAX_PREVIEW_HEIGHT = 360;
/** Vertical distance past which a horizontal frame-slide transitions cleanly into a vertical block drag. */
const VERTICAL_ESCAPE_PX = 32;

interface DropIndicator {
  showBox(x: number, y: number, width: number, height: number, label: string, merge?: boolean): void;
  showLine(x: number, y: number, width: number, label: string): void;
  hide(): void;
  remove(): void;
}

interface MergeTarget {
  context: LayoutContext;
  plan: BlockMergePlan;
}

/**
 * The top grip moves the whole block. A narrow non-floating frame can slide across its own line
 * when the drag starts horizontally. Other drags use the existing paragraph and wrap targets.
 */
export function setUpBlockMove(root: HTMLElement, context: LayoutContext): void {
  const handle = root.createDiv({ cls: "vml-handle vml-frame__move", attr: { "aria-label": t("moveLayout"), role: "button" } });
  setIcon(handle, "grip-horizontal");
  handle.addEventListener("pointerdown", (event) => {
    // CodeMirror finds a view from its outer element only.
    const editorEl = root.closest<HTMLElement>(".cm-editor");
    const view = editorEl ? EditorView.findFromDOM(editorEl) : null;
    if (event.button !== 0 || !view) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    startMove(view, root, context, event);
  });
  setUpTextColumnGrips(root, context);
}

/**
 * Adds a drag-out grip to every populated text column of an editable media+text block so users can
 * drag it across the block to swap sides or outside the block to detach it at any paragraph gap.
 */
function setUpTextColumnGrips(root: HTMLElement, context: LayoutContext): void {
  if (!hasTextColumns(context.model)) {
    return;
  }
  for (const textEl of Array.from(root.querySelectorAll<HTMLElement>(":scope > .vml-layout__text[data-side]"))) {
    const side: TextSide | null = textEl.dataset.side === "left"
      ? "left"
      : textEl.dataset.side === "right"
        ? "right"
        : null;
    if (!side || (side === "left" ? context.block.leftText : context.block.rightText) === null) {
      continue;
    }
    const grip = textEl.createDiv({
      cls: "vml-handle vml-text__grip",
      attr: {
        "aria-label": t("detachText"),
        title: t("detachText"),
        role: "button",
      },
    });
    grip.tabIndex = 0;
    setIcon(grip, "grip-vertical");
    grip.addEventListener("mousedown", (event) => {
      event.stopPropagation();
    });
    grip.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    grip.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const edits = planDetachTextColumn(context.block, side, side === "left" ? "before" : "after");
      if (edits) {
        void commitEdits(context.app, context.sourcePath, edits, context);
      }
    });
    grip.addEventListener("pointerdown", (event) => {
      const editorEl = root.closest<HTMLElement>(".cm-editor");
      const view = editorEl ? EditorView.findFromDOM(editorEl) : null;
      if (event.button !== 0 || !view || root.querySelector(".vml-text-editor") !== null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      startTextColumnDrag(view, root, textEl, grip, side, context, event);
    });
  }
}

function startTextColumnDrag(
  view: EditorView,
  root: HTMLElement,
  textEl: HTMLElement,
  grip: HTMLElement,
  side: TextSide,
  context: LayoutContext,
  start: PointerEvent,
): void {
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? window;
  const text = view.state.doc.toString();
  const lines = text.split("\n");
  const widget = root.closest<HTMLElement>(".vml-live-preview");
  const at = context.position?.() ?? (widget ? view.posAtDOM(widget) : null);
  const line = at === null ? context.block.openLine : view.state.doc.lineAt(at).number - 1;
  const block = blockForMove(lines, context.block, line);
  if (typeof block === "string") {
    new Notice(t(block === "not-found" ? "writeNotFound" : "writeAmbiguous"));
    return;
  }
  const id = blockIdentity(context.block);
  if (id) {
    identifyBlock(block, id);
  }

  const gaps = moveGaps(lines);
  const canSwap = planSwapTextSides(block) !== null;
  const rtl = win.getComputedStyle(root).direction === "rtl";
  const ghost = createDragGhost(doc, null, "text");
  const indicator = createDropIndicator(doc);
  let dragging = false;
  let target: { kind: "swap" } | { kind: "detach"; gapLine: number } | null = null;
  let pointer = { x: start.clientX, y: start.clientY };
  let frame = 0;

  const lineTop = (lineIndex: number): number => {
    const { doc: state } = view.state;
    const top = lineIndex < state.lines
      ? view.lineBlockAt(state.line(lineIndex + 1).from).top
      : view.lineBlockAt(state.length).bottom;
    return top + view.documentTop;
  };

  const place = (): void => {
    const mediaEl = root.querySelector<HTMLElement>(":scope > .vml-layout__media");
    const sameBlock = textColumnSwapTarget(
      pointer.x,
      pointer.y,
      side,
      root.getBoundingClientRect(),
      mediaEl?.getBoundingClientRect() ?? null,
      rtl,
    );
    if (sameBlock.insideRoot) {
      if (sameBlock.swapRect && canSwap) {
        target = { kind: "swap" };
        const box = sameBlock.swapRect;
        indicator.showBox(box.left, box.top, box.right - box.left, box.bottom - box.top, t("swapTextMedia"), true);
      } else {
        target = null;
        indicator.hide();
      }
      return;
    }

    const content = view.contentDOM.getBoundingClientRect();
    const tops: GapTop[] = gaps.map((gapLine) => ({ line: gapLine, top: lineTop(gapLine) }));
    const gap = pickGap(tops, pointer.y, false);
    if (!gap) {
      target = null;
      indicator.hide();
      return;
    }
    target = { kind: "detach", gapLine: gap.line };
    indicator.showLine(content.left, gap.top - view.defaultLineHeight / 2, content.width, t("detachTextHere"));
  };

  const scroll = (): void => {
    frame = 0;
    const rect = view.scrollDOM.getBoundingClientRect();
    const above = rect.top + SCROLL_EDGE - pointer.y;
    const below = pointer.y - (rect.bottom - SCROLL_EDGE);
    const speed = above > 0 ? -edgeSpeed(above) : below > 0 ? edgeSpeed(below) : 0;
    if (dragging && speed !== 0) {
      view.scrollDOM.scrollTop += speed;
      place();
      frame = win.requestAnimationFrame(scroll);
    }
  };

  const stop = (): void => {
    if (frame) {
      win.cancelAnimationFrame(frame);
      frame = 0;
    }
    grip.removeClass("is-active");
    textEl.removeClass("vml-layout__text--dragging");
    root.removeClass("vml-layout--moving");
    doc.body.removeClass("vml-is-dragging");
    ghost.remove();
    indicator.remove();
  };

  trackPointer(view.dom, start, {
    onMove(event) {
      pointer = { x: event.clientX, y: event.clientY };
      if (!dragging) {
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < DRAG_THRESHOLD) {
          return;
        }
        dragging = true;
        grip.addClass("is-active");
        textEl.addClass("vml-layout__text--dragging");
        root.addClass("vml-layout--moving");
        doc.body.addClass("vml-is-dragging");
      }
      ghost.move(event.clientX, event.clientY);
      place();
      if (!frame) {
        frame = win.requestAnimationFrame(scroll);
      }
    },
    onEnd() {
      stop();
      if (!dragging) {
        return;
      }
      swallowNextClick(doc);
      if (!target) {
        return;
      }
      if (view.state.doc.toString() !== text) {
        new Notice(t("writeNotFound"));
        return;
      }
      if (target.kind === "swap") {
        const swapEdit = planSwapTextSides(block);
        if (swapEdit) {
          void commitEdits(context.app, context.sourcePath, [swapEdit], { ...context, view, readSet: [{ fromLine: 0, lines }] });
        }
        return;
      }
      const edits = planDetachTextColumn(block, side, { gapLine: target.gapLine, docLines: lines });
      if (edits && edits.length > 0) {
        void commitEdits(context.app, context.sourcePath, edits, { ...context, view, readSet: [{ fromLine: 0, lines }] });
      }
    },
    onCancel: stop,
  });
}

function startMove(view: EditorView, root: HTMLElement, context: LayoutContext, start: PointerEvent): void {
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? window;
  const text = view.state.doc.toString();
  const lines = text.split("\n");
  // A widget is kept while its block's text stays the same, so the block may have moved since.
  const widget = root.closest<HTMLElement>(".vml-live-preview");
  const at = context.position?.() ?? (widget ? view.posAtDOM(widget) : null);
  const line = at === null ? context.block.openLine : view.state.doc.lineAt(at).number - 1;
  const block = blockForMove(lines, context.block, line);
  if (typeof block === "string") {
    new Notice(t(block === "not-found" ? "writeNotFound" : "writeAmbiguous"));
    return;
  }

  const gaps = moveGaps(lines);
  const model = context.model;
  const leaf = root.closest(".workspace-leaf");
  const canMerge = isTextOnly(model) || (model.rows.length > 0 && !hasTextColumns(model));
  const movingBlocks = findV2Blocks(lines);
  const movingIndex = movingBlocks.findIndex((candidate) => candidate.openLine === block.openLine);
  const currentVisualSkip = movingIndex < 0 ? model.skip ?? 0 : visualWrapSkip(lines, movingBlocks, movingIndex);
  const layout = root.getBoundingClientRect();
  const travel = (root.parentElement?.getBoundingClientRect().width ?? 0) - layout.width;
  const canSlide = model.wrap === null && effectiveFrameWidth(model) !== null && travel > 0;
  const initialOffset = frameOffset(model, defaultLayoutAlign());
  const ghost = createDragGhost(doc, root.querySelector(".vml-item__media"));
  const indicator = createDropIndicator(doc);
  let drag: "horizontal" | "vertical" | null = null;
  let offset = initialOffset;
  let placement: Placement | null = null;
  let mergeTarget: MergeTarget | null = null;
  let pointer = { x: start.clientX, y: start.clientY };
  let frame = 0;

  /** Top of a line on screen; the line count stands for the end of the note. */
  const lineTop = (line: number): number => {
    const { doc: state } = view.state;
    const top = line < state.lines ? view.lineBlockAt(state.line(line + 1).from).top : view.lineBlockAt(state.length).bottom;
    return top + view.documentTop;
  };
  const initialAnchorTop = lineTop(block.openLine);

  const findMerge = (): (MergeTarget & { rect: DOMRect }) | null => {
    if (!canMerge) {
      return null;
    }
    const hit = doc.elementFromPoint(pointer.x, pointer.y);
    const targetRoot = hit?.closest<HTMLElement>(".vml-layout")
      ?? hit?.closest(".vml-live-preview")?.querySelector<HTMLElement>(".vml-layout") ?? null;
    if (!targetRoot || targetRoot === root || targetRoot.closest(".workspace-leaf") !== leaf
      || targetRoot.querySelector(".vml-text-editor") !== null) {
      return null;
    }
    const targetContext = layoutContextOf(targetRoot);
    if (!targetContext || targetContext.sourcePath !== context.sourcePath || !isEditable(targetContext.block)
      || targetContext.block.openLine === block.openLine) {
      return null;
    }
    const rect = targetRoot.getBoundingClientRect();
    const plan = blockMergeDrop(pointer.x, pointer.y, rect, model, targetContext.model);
    return plan ? { context: targetContext, plan, rect } : null;
  };

  const place = (): void => {
    const hovered = findMerge();
    if (hovered) {
      mergeTarget = { context: hovered.context, plan: hovered.plan };
      placement = null;
      const half = hovered.rect.width / 2;
      const boxX = hovered.plan.hoverSide === "left" ? hovered.rect.left : hovered.rect.left + half;
      const label = t(hovered.plan.hoverSide === "left" ? "mergeLeft" : "mergeRight");
      indicator.showBox(boxX, hovered.rect.top, half, hovered.rect.height, label, true);
      return;
    }
    mergeTarget = null;

    const content = view.contentDOM.getBoundingClientRect();
    const wrap = hasTextColumns(model) ? null : wrapZone(pointer.x, content.left, content.right);
    const tops: GapTop[] = gaps.map((line) => ({ line, top: lineTop(line) }));
    const gap = pickGap(tops, pointer.y, wrap !== null);
    if (!gap) {
      placement = null;
      indicator.hide();
      return;
    }

    const lineHeight = view.defaultLineHeight;
    const samePlace = isSamePlace(lines, block, gap.line);
    if (wrap === null) {
      if (samePlace && model.wrap === null) {
        placement = null;
        indicator.hide();
        return;
      }
      placement = { line: gap.line, wrap: null, skip: 0 };
      indicator.showLine(content.left, gap.top - lineHeight / 2, content.width, hasTextColumns(model) ? t("moveHere") : t("wrapNone"));
      return;
    }
    const targetTop = samePlace ? lineTop(block.openLine) : gap.top;
    const renderedTop = root.isConnected ? root.getBoundingClientRect().top : layout.top + targetTop - initialAnchorTop;
    const { skip, top } = wrappedDrop(pointer.y, targetTop, renderedTop, currentVisualSkip,
      lineHeight, MAX_WRAP_SKIP, samePlace && wrap === model.wrap);
    // Where it shows, ahead of any float written earlier that starts lower.
    placement = placeAboveEarlierFloats(lines, block, { line: gap.line, wrap, skip }, top, lineTop, lineHeight);

    const width = (effectiveWidth(setWrap(model, wrap)) ?? 1) * content.width;
    const height = Math.min(MAX_PREVIEW_HEIGHT, Math.max(MIN_PREVIEW_HEIGHT, layout.height * (width / Math.max(layout.width, 1))));
    const label = t(wrap === "left" ? "wrapLeft" : "wrapRight") + (placement.skip > 0 ? ` · ${t("dropSkip", { lines: String(placement.skip) })}` : "");
    indicator.showBox(wrap === "left" ? content.left : content.right - width, top, width, height, label);
  };

  const scroll = (): void => {
    frame = 0;
    const rect = view.scrollDOM.getBoundingClientRect();
    const above = rect.top + SCROLL_EDGE - pointer.y;
    const below = pointer.y - (rect.bottom - SCROLL_EDGE);
    const speed = above > 0 ? -edgeSpeed(above) : below > 0 ? edgeSpeed(below) : 0;
    if (drag === "vertical" && speed !== 0) {
      view.scrollDOM.scrollTop += speed;
      place();
      frame = win.requestAnimationFrame(scroll);
    }
  };

  const stop = (): void => {
    if (frame) {
      win.cancelAnimationFrame(frame);
      frame = 0;
    }
    root.removeClass("vml-layout--moving");
    if (drag === "horizontal") root.setCssProps({ "--vml-preview-frame-offset": "" });
    doc.body.removeClass("vml-is-dragging");
    ghost.remove();
    indicator.remove();
  };

  // The widget may be redrawn while the editor scrolls, so the gesture is followed on the editor.
  trackPointer(view.dom, start, {
    onMove(event) {
      pointer = { x: event.clientX, y: event.clientY };
      const dx = event.clientX - start.clientX;
      const dy = event.clientY - start.clientY;
      if (!drag) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) {
          return;
        }
        drag = canSlide && Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical";
        root.toggleClass("vml-layout--moving", drag === "vertical");
        doc.body.addClass("vml-is-dragging");
      }
      if (drag === "horizontal") {
        if (Math.abs(dy) >= VERTICAL_ESCAPE_PX && Math.abs(dy) > Math.abs(dx)) {
          drag = "vertical";
          offset = initialOffset;
          root.setCssProps({ "--vml-preview-frame-offset": "" });
          root.addClass("vml-layout--moving");
        } else {
          offset = dx === 0 ? initialOffset : positionOffset(initialOffset * travel, dx, travel, 0);
          root.setCssProps({ "--vml-preview-frame-offset": String(offset) });
          return;
        }
      }
      ghost.move(event.clientX, event.clientY);
      place();
      if (!frame) {
        frame = win.requestAnimationFrame(scroll);
      }
    },
    onEnd() {
      stop();
      if (!drag) {
        return;
      }
      swallowNextClick(doc);
      if (drag === "horizontal") {
        if (offset === initialOffset) {
          return;
        }
        if (view.state.doc.toString() !== text) {
          new Notice(t("writeNotFound"));
          return;
        }
        const edit = planModelEdit(block, setFramePosition(model, offset));
        if (edit) {
          void commitEdits(context.app, context.sourcePath, [edit], { ...context, view, readSet: [{ fromLine: 0, lines }] });
        }
        return;
      }
      if (mergeTarget) {
        if (view.state.doc.toString() !== text) {
          new Notice(t("writeNotFound"));
          return;
        }
        const sourceBlock = blockIdentity(context.block) ? context.block : block;
        const targetBlock = resolveTargetBlock(lines, mergeTarget.context, view);
        if (!targetBlock) {
          new Notice(t("writeNotFound"));
          return;
        }
        const edits = mergeTarget.plan.keep === "media"
          ? planMergeTextAndMedia(sourceBlock, targetBlock, mergeTarget.plan.textSide, "media")
          : planMergeTextAndMedia(targetBlock, sourceBlock, mergeTarget.plan.textSide, "text");
        if (!edits) {
          new Notice(t("cannotMergeTextMedia"));
          return;
        }
        void commitEdits(context.app, context.sourcePath, edits, { ...context, view, readSet: [{ fromLine: 0, lines }] });
        return;
      }
      if (placement === null) {
        return;
      }
      // The block and drop gaps belong to the note as it was when the drag started.
      if (view.state.doc.toString() !== text) {
        new Notice(t("writeNotFound"));
        return;
      }
      const edits = planPlacement(lines, block, placement);
      if (edits && edits.length > 0) {
        void commitEdits(context.app, context.sourcePath, edits, { ...context, view, readSet: [{ fromLine: 0, lines }] });
      }
    },
    onCancel: stop,
  });
}

function resolveTargetBlock(lines: readonly string[], targetContext: LayoutContext, view: EditorView): V2Block | null {
  if (blockIdentity(targetContext.block)) {
    return targetContext.block;
  }
  const at = targetContext.position?.() ?? null;
  const line = at === null ? targetContext.block.openLine : view.state.doc.lineAt(at).number - 1;
  const found = blockForMove(lines, targetContext.block, line);
  return typeof found === "string" ? null : found;
}

function edgeSpeed(depth: number): number {
  return Math.min(SCROLL_SPEED, (depth / SCROLL_EDGE) * SCROLL_SPEED);
}

function createDropIndicator(doc: Document): DropIndicator {
  const el = doc.body.createDiv({ cls: "vml-block-drop is-hidden" });
  const label = el.createDiv({ cls: "vml-block-drop__label" });
  const show = (x: number, y: number, width: number, height: number, text: string, line: boolean, merge: boolean): void => {
    el.removeClass("is-hidden");
    el.toggleClass("vml-block-drop--line", line);
    el.toggleClass("vml-block-drop--merge", merge);
    el.setCssProps({
      "--vml-drop-x": `${x}px`,
      "--vml-drop-y": `${y}px`,
      "--vml-drop-width": `${width}px`,
      "--vml-drop-height": `${height}px`,
    });
    label.setText(text);
  };
  return {
    showBox: (x, y, width, height, text, merge = false) => show(x, y, width, height, text, false, merge),
    showLine: (x, y, width, text) => show(x, y, width, 3, text, true, false),
    hide: () => el.addClass("is-hidden"),
    remove: () => el.remove(),
  };
}
