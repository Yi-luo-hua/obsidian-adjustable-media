import { Menu, Notice, TFile, setIcon, type App } from "obsidian";

import { MAX_ROW_HEIGHT, MIN_BLOCK_WIDTH, MIN_ROW_HEIGHT, MIN_SINGLE_WIDTH, type TextSide, type V2Block } from "../format/v2.ts";
import { isEditable, planAddMediaToTextBlock, planDetachTextColumn, planModelEdit, planMoveOut, planSwapTextSides, planUnwrap, type BlockEdit, type EditFailureReason, type LinesAround } from "../layout/edits.ts";
import { dropTarget, frameResizeDirection, outerFrameResizeDirection, positionOffset, resizePair, swapTextTarget, textBlockDropSide, weightsFromWidths, type ItemBox, type RowBox, type TextColumnBox } from "../layout/geometry.ts";
import { MULTI_ROW_GAP, resizeProportionedPair } from "../layout/rowGeometry.ts";
import {
  altCaption,
  canAddText,
  effectiveWidth,
  effectiveFrameWidth,
  hasFrameWidth,
  hasTextColumns,
  initialImageFrame,
  insertItem,
  isTextOnly,
  keepSingleSizes,
  maxBlockWidth,
  moveItem,
  removeItem,
  resetWeights,
  rowOffset,
  scaleRows,
  setAlign,
  setBlockWidth,
  setBlockCaption,
  setFrameWidth,
  setCaption,
  setCaptionAlign,
  setPosition,
  setRowHeight,
  setWebHeight,
  webHeight,
  rowHeightForResize,
  resetSingleSize,
  setSingleWidth,
  setTextLayout,
  setValign,
  setWeights,
  setWrap,
  textLayoutOf,
  type ItemPosition,
  type LayoutModel,
  type MoveTarget,
} from "../layout/model.ts";
import { writeBlockEdits, type WriteOptions } from "../layout/writeBack.ts";
import { CaptionModal } from "./captionModal.ts";
import { createDragGhost } from "./dragGhost.ts";
import { copyEmbedText, copyImageBitmap } from "./imageCopy.ts";
import { altCaptions, applySizing, defaultLayoutAlign } from "./layoutView.ts";
import { resolveMedia } from "./media.ts";
import { liveMediaUrl } from "./mediaRefresh.ts";
import { MediaViewer, type ViewerImage } from "./mediaViewer.ts";
import { reportWriteError, t, type MessageKey } from "./messages.ts";
import { trackPointer } from "./pointer.ts";
import { TextLayoutModal } from "./textLayoutModal.ts";
import { splitTextColumns } from "../markdown/textColumns.ts";
import { eventElement } from "./windows.ts";
import { menuToggle } from "./menuToggle.ts";

/** A layout drawn in live preview, as its interactions see it. Reading view only shows layouts. */
export interface LayoutContext extends WriteOptions {
  app: App;
  sourcePath: string;
  block: V2Block;
  model: LayoutModel;
  /** Starts typing the text on one side of the media right in the layout. */
  editText?: (side: TextSide) => void;
  /** Explicit source editing, available from the layout's context menu. */
  editSource?: () => void;
  /** Where the block starts in the note now, found from its widget. */
  position?: () => number;
}

export type DropTarget =
  | MoveTarget
  | { kind: "swapText"; side: TextSide }
  | { kind: "besideText"; mediaSide: TextSide };

export interface DropState {
  root: HTMLElement;
  context: LayoutContext;
  target: DropTarget;
}

type FrameEdge = "right" | "bottom" | "corner";

/** The width a layout's share is of, and what its frame takes from the width of its rows, in pixels. */
interface FrameMetrics {
  available: number;
  inset: number;
}

const contexts = new WeakMap<HTMLElement, LayoutContext>();

/** Returns the live-preview context registered for a rendered layout element, if any. */
export function layoutContextOf(root: HTMLElement): LayoutContext | undefined {
  return contexts.get(root);
}
export const DRAG_THRESHOLD = 6;
/** How far a column divider must move to count as a drag, so the clicks of a double-click write nothing. */
const RESIZE_THRESHOLD = 3;
const MIN_COLUMN_WIDTH = 60;
/** How close to left, center or right a single item snaps while it is dragged sideways. */
const POSITION_SNAP = 10;
/** A single item that leaves less room than this in its row has nowhere to go sideways. */
const MIN_FREE_SPACE = 4;
const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const FAILURE_MESSAGES: Record<EditFailureReason, MessageKey> = {
  "not-found": "writeNotFound",
  ambiguous: "writeAmbiguous",
  overlap: "writeOverlap",
  "read-only": "unreadableSettings",
  "stale-dependency": "writeNotFound",
};
const FRAME_LABELS: Record<FrameEdge, MessageKey> = {
  right: "resizeBlockWidth",
  bottom: "resizeBlockHeight",
  corner: "resizeBlock",
};
const DROP_CLASSES = [
  "vml-exit-before",
  "vml-exit-after",
  "vml-drop-before",
  "vml-drop-after",
  "vml-drop-row-before",
  "vml-drop-row-after",
  "vml-drop-swap",
  "vml-drop-merge-left",
  "vml-drop-merge-right",
  "vml-layout--drop-target",
];

/**
 * Makes a layout drawn in live preview editable: drag to reorder (also into other blocks of the same
 * note in the same pane) or to move a single item sideways, resize rows, columns, single items and the
 * whole layout by its frame, and a context menu. Its images open in the plugin's viewer. Every change
 * goes through the layout model and the write-back layer; the view never edits the note itself.
 * Blocks that are not editable (docs/DESIGN.md, section 1.3) stay display-only.
 */
export function attachInteractions(root: HTMLElement, context: LayoutContext): void {
  contexts.set(root, context);
  setUpViewer(root, context);
  if (!isEditable(context.block)) {
    setUpLayoutMenu(root, context);
    return;
  }

  root.addClass("vml-layout--interactive");
  for (const rowEl of Array.from(root.querySelectorAll<HTMLElement>(".vml-row"))) {
    const row = Number(rowEl.dataset.row);
    setUpRow(rowEl, row, context);
    for (const itemEl of Array.from(rowEl.querySelectorAll<HTMLElement>(".vml-item"))) {
      setUpItem(root, itemEl, { row, index: Number(itemEl.dataset.index) }, context);
    }
  }
  setUpFrame(root, context);
  if (isTextOnly(context.model)) {
    setUpTextBlockMenu(root, context);
  }
  setUpLayoutMenu(root, context);
}

function textColumnBoxes(root: HTMLElement): TextColumnBox[] {
  const rootRect = root.getBoundingClientRect();
  return Array.from(root.querySelectorAll<HTMLElement>(":scope > .vml-layout__text"), (textEl) => {
    const rect = textEl.getBoundingClientRect();
    return {
      side: textEl.dataset.side === "right" ? "right" : "left",
      rect: {
        left: rect.left,
        right: rect.right,
        top: Math.min(rect.top, rootRect.top),
        bottom: Math.max(rect.bottom, rootRect.bottom),
      },
    };
  });
}

/** Where an item dragged from `leaf` would land in a layout of the note at (x, y), if anywhere. */
export function findDrop(
  doc: Document,
  sourcePath: string,
  leaf: Element | null,
  x: number,
  y: number,
  sourceRoot?: HTMLElement | null,
): DropState | null {
  const hit = doc.elementFromPoint(x, y);
  const targetRoot = hit?.closest<HTMLElement>(".vml-layout")
    ?? hit?.closest(".vml-live-preview")?.querySelector<HTMLElement>(".vml-layout") ?? null;
  const targetContext = targetRoot ? contexts.get(targetRoot) : undefined;
  if (!targetRoot || !targetContext || targetContext.sourcePath !== sourcePath || !isEditable(targetContext.block)) {
    return null;
  }
  // The same note open in two panes would otherwise let one drag edit a block twice.
  if (targetRoot.closest(".workspace-leaf") !== leaf) {
    return null;
  }

  if (isTextOnly(targetContext.model)) {
    if (targetRoot === sourceRoot || targetRoot.querySelector(".vml-text-editor") !== null) {
      return null;
    }
    const mediaSide = textBlockDropSide(x, y, targetRoot.getBoundingClientRect());
    return mediaSide ? { root: targetRoot, context: targetContext, target: { kind: "besideText", mediaSide } } : null;
  }

  if (sourceRoot === targetRoot && hasTextColumns(targetContext.model) && targetRoot.querySelector(".vml-text-editor") === null) {
    const swapSide = swapTextTarget(x, y, textColumnBoxes(targetRoot));
    if (swapSide) {
      return { root: targetRoot, context: targetContext, target: { kind: "swapText", side: swapSide } };
    }
  }

  const rows: RowBox[] = Array.from(targetRoot.querySelectorAll<HTMLElement>(".vml-row"), (rowEl) => ({
    row: Number(rowEl.dataset.row),
    rect: rowEl.getBoundingClientRect(),
  }));
  const items: ItemBox[] = Array.from(targetRoot.querySelectorAll<HTMLElement>(".vml-item"), (itemEl) => ({
    row: Number(itemEl.closest<HTMLElement>(".vml-row")?.dataset.row),
    index: Number(itemEl.dataset.index),
    rect: itemEl.getBoundingClientRect(),
  }));
  const target = dropTarget(x, y, rows, items);
  return target ? { root: targetRoot, context: targetContext, target } : null;
}

export function showDropIndicator({ root, target }: DropState): void {
  root.addClass("vml-layout--drop-target");
  if (target.kind === "swapText") {
    const textEl = root.querySelector<HTMLElement>(`:scope > .vml-layout__text[data-side="${target.side}"]`);
    textEl?.addClass("vml-drop-swap");
    textEl?.setAttribute("data-vml-drop-label", t("swapTextMedia"));
    return;
  }
  if (target.kind === "besideText") {
    root.addClass(target.mediaSide === "left" ? "vml-drop-merge-left" : "vml-drop-merge-right");
    root.setAttribute("data-vml-drop-label", t(target.mediaSide === "left" ? "mergeLeft" : "mergeRight"));
    return;
  }
  if (target.kind === "beside") {
    root.querySelector(`.vml-row[data-row="${target.position.row}"] .vml-item[data-index="${target.position.index}"]`)
      ?.addClass(target.side === "before" ? "vml-drop-before" : "vml-drop-after");
    return;
  }
  const below = root.querySelector(`.vml-row[data-row="${target.beforeRow}"]`);
  if (below) {
    below.addClass("vml-drop-row-before");
  } else {
    root.querySelector(`.vml-row[data-row="${target.beforeRow - 1}"]`)?.addClass("vml-drop-row-after");
  }
}

export function clearDropIndicators(doc: Document): void {
  for (const cls of DROP_CLASSES) {
    doc.querySelectorAll(`.${cls}`).forEach((el) => el.removeClass(cls));
  }
  doc.querySelectorAll("[data-vml-drop-label]").forEach((el) => el.removeAttribute("data-vml-drop-label"));
}

/**
 * The browser still reports a click where a drag ends, and live preview would select the image under
 * the pointer for it, so the click right after a drag is dropped.
 */
export function swallowNextClick(doc: Document): void {
  const swallow = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  doc.addEventListener("click", swallow, { capture: true, once: true });
  window.setTimeout(() => doc.removeEventListener("click", swallow, { capture: true }), 0);
}

/** Writes planned edits through their originating editor when provided. Returns whether the note changed. */
export async function commitEdits(app: App, sourcePath: string, edits: Array<BlockEdit | null>, options?: WriteOptions): Promise<boolean> {
  const planned = edits.filter((edit): edit is BlockEdit => edit !== null);
  if (planned.length === 0) {
    return false;
  }

  const file = app.vault.getAbstractFileByPath(sourcePath);
  if (!(file instanceof TFile)) {
    new Notice(t("fileMissing"));
    return false;
  }

  try {
    const result = await writeBlockEdits(app, file, planned, options);
    if (!result.ok) new Notice(t(FAILURE_MESSAGES[result.reason]));
    return result.ok;
  } catch (error) {
    reportWriteError(error);
    return false;
  }
}

function setUpViewer(root: HTMLElement, context: LayoutContext): void {
  for (const itemEl of Array.from(root.querySelectorAll<HTMLElement>(".vml-item"))) {
    const position = { row: Number(itemEl.closest<HTMLElement>(".vml-row")?.dataset.row), index: Number(itemEl.dataset.index) };
    if (context.model.rows[position.row]?.items[position.index]?.embed.kind !== "image") {
      continue;
    }
    itemEl.addEventListener("dblclick", (event) => {
      if (eventElement(event)?.closest(".vml-handle, .vml-image-actions")) {
        return;
      }
      event.preventDefault();
      openViewer(context, position);
    });
  }
}

/** Opens the viewer on an image, with the layout's other images a key press away. */
function openViewer(context: LayoutContext, position: ItemPosition): void {
  const images: ViewerImage[] = [];
  let index = 0;
  context.model.rows.forEach((row, rowIndex) => {
    row.items.forEach((item, itemIndex) => {
      const media = item.embed.kind === "image" ? resolveMedia(context.app, item.embed, context.sourcePath) : null;
      if (!media) {
        return;
      }
      if (rowIndex === position.row && itemIndex === position.index) {
        index = images.length;
      }
      images.push({
        url: media.url,
        alt: item.embed.alt || item.embed.target,
        file: media.file,
      });
    });
  });
  if (images.length > 0) {
    new MediaViewer(context.app, images, index).open();
  }
}

type ExitSide = "before" | "after";

function removeFromLayout(context: LayoutContext, position: ItemPosition, action: ExitSide | "delete"): void {
  const taken = removeItem(context.model, position);
  if (!taken) return;
  const edit = action === "delete"
    ? planModelEdit(context.block, taken.model)
    : planMoveOut(context.block, taken.model, taken.item.embed, linesAround(context), action);
  void commitEdits(context.app, context.sourcePath, [edit], context);
}

// A successful edit returns focus to CodeMirror while Delete can still be held.
function consumeHeldDelete(doc: Document): void {
  const release = (): void => {
    doc.removeEventListener("keydown", repeat, true);
    doc.removeEventListener("keyup", up, true);
    doc.defaultView?.removeEventListener("blur", release);
  };
  const repeat = (event: KeyboardEvent): void => {
    if (event.key !== "Delete") return;
    if (!event.repeat) return release();
    event.preventDefault();
    event.stopPropagation();
  };
  const up = (event: KeyboardEvent): void => {
    if (event.key === "Delete") release();
  };
  doc.addEventListener("keydown", repeat, true);
  doc.addEventListener("keyup", up, true);
  doc.defaultView?.addEventListener("blur", release);
}

function addDragGrip(host: HTMLElement): HTMLElement {
  const grip = host.createDiv({ cls: "vml-handle vml-item__grip", attr: { "aria-label": t("dragHandle"), role: "button" } });
  setIcon(grip, "grip-vertical");
  return grip;
}

function imageActions(itemEl: HTMLElement, context: LayoutContext, position: ItemPosition): void {
  const actions = itemEl.createDiv({ cls: "vml-image-actions" });
  addDragGrip(actions);
  // Synthesized hover on touch can retarget the first tap to a newly visible button.
  // Only show the toolbar after a tap, outside the image.
  const avoidSourceButton = (): void => {
    if (position.row !== 0 || itemEl.hasClass("vml-touch-actions")) return;
    const source = itemEl.closest(".vml-layout")?.querySelector(".vml-edit-source");
    if (!source) return;
    const button = source.getBoundingClientRect();
    const box = itemEl.getBoundingClientRect();
    const overlap = box.top < button.bottom && box.right - actions.offsetWidth - 6 < button.right;
    actions.setCssProps({ "--vml-actions-top": overlap ? `${button.bottom - box.top + 4}px` : "6px" });
  };
  itemEl.addEventListener("pointerenter", event => {
    if (event.pointerType !== "mouse") return;
    itemEl.removeClass("vml-touch-actions");
    avoidSourceButton();
  });
  itemEl.addEventListener("focus", avoidSourceButton);
  itemEl.addEventListener("pointerdown", event => {
    if (eventElement(event)?.closest(".vml-image-actions")) return;
    itemEl.toggleClass("vml-touch-actions", event.pointerType === "touch");
  });
  itemEl.addEventListener("click", event => {
    if (!itemEl.hasClass("vml-touch-actions")) return;
    // Obsidian's mobile single-tap viewer would cover the toolbar.
    event.preventDefault();
    event.stopPropagation();
    const box = itemEl.getBoundingClientRect();
    const pane = itemEl.closest(".cm-scroller")?.getBoundingClientRect();
    const width = actions.offsetWidth;
    const centered = box.left + (box.width - width) / 2;
    const left = pane ? Math.max(pane.left, Math.min(centered, pane.right - width)) : centered;
    // The mobile header can still be translated offscreen when the tap brings it back.
    const header = itemEl.closest(".workspace-leaf")?.querySelector<HTMLElement>(".view-header");
    const top = Math.max(pane?.top ?? 0, header ? header.offsetTop + header.offsetHeight : 0);
    const below = box.top - top < actions.offsetHeight + 24;
    // If both edges are off screen, keep the toolbar in the visible part of the image.
    const outside = box.bottom + 22;
    const y = pane && outside + actions.offsetHeight > pane.bottom ? top + 8 : outside;
    actions.setCssProps({
      "--vml-actions-left": `${left - box.left}px`,
      "--vml-actions-below": `${y - box.top}px`,
    });
    actions.toggleClass("vml-image-actions--below", below);
    itemEl.focus({ preventScroll: true });
  });
  for (const [label, icon, action] of [
    ["moveOut", "log-out", "after"],
    ["deleteImageEmbed", "trash-2", "delete"],
  ] as const) {
    const button = actions.createEl("button", {
      cls: "clickable-icon",
      attr: { type: "button", "aria-label": t(label), title: t(label) },
    });
    setIcon(button, icon);
    button.addEventListener("click", event => {
      event.stopPropagation();
      removeFromLayout(context, position, action);
    });
  }
}

function setUpItem(root: HTMLElement, itemEl: HTMLElement, position: ItemPosition, context: LayoutContext): void {
  const item = context.model.rows[position.row]?.items[position.index];
  if (!item) {
    return;
  }

  if (item.embed.kind === "web") setUpWebHeightHandle(itemEl, position, context);

  if (item.embed.kind === "image") imageActions(itemEl, context, position);
  itemEl.tabIndex = 0;
  itemEl.setAttribute("aria-label", item.embed.kind === "mermaid" ? t("mermaidDiagram") : item.embed.alt || item.embed.target);
  itemEl.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    showItemMenu(event, context, position, itemEl);
  });
  itemEl.addEventListener("keydown", (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = itemEl.getBoundingClientRect();
      showItemMenu({ x: rect.left + 16, y: rect.top + 16 }, context, position, itemEl);
      return;
    }
    const deleting = item.embed.kind === "image" && event.key === "Delete" && event.target === itemEl
      && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.isComposing;
    const copying = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "c";
    if (deleting || copying) {
      if (event.repeat) {
        return;
      }
      const body = itemEl.ownerDocument?.body;
      if (
        root.hasClass("vml-layout--dragging")
        || root.hasClass("vml-layout--resizing")
        || (typeof body?.hasClass === "function"
          && (body.hasClass("vml-is-dragging") || body.hasClass("vml-pointer-tracking")))
      ) {
        return;
      }
      const target = eventElement(event);
      if (isEditableTarget(target)) {
        return;
      }
      if (itemEl.ownerDocument?.getSelection?.()?.isCollapsed === false) {
        return;
      }
      const currentItem = context.model.rows[position.row]?.items[position.index];
      if (!currentItem) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (deleting) {
        consumeHeldDelete(itemEl.ownerDocument);
        removeFromLayout(context, position, "delete");
        return;
      }
      void copyEmbedText(currentItem, itemEl.ownerDocument?.defaultView ?? undefined);
    }
  });

  // A scroll can cross the drag threshold before WebView sends pointercancel.
  // Touch starts on the grip only, so a swipe never dims or repositions the image.
  const touchGrip = item.embed.kind === "mermaid" || item.embed.kind === "image";
  let dragFrom = itemEl;
  if (item.embed.kind === "mermaid" || item.embed.kind === "video" || item.embed.kind === "excalidraw" || item.embed.kind === "web") {
    const grip = addDragGrip(itemEl);
    if (item.embed.kind === "video" || item.embed.kind === "excalidraw" || item.embed.kind === "web") dragFrom = grip;
    if (item.embed.kind === "web") {
      const toggleMenu = menuToggle(grip);
      let clickStart: { x: number; y: number } | null = null;
      let moved = false;
      grip.addEventListener("pointerdown", event => {
        clickStart = { x: event.clientX, y: event.clientY }; moved = false;
      });
      grip.addEventListener("pointermove", event => {
        if (clickStart && Math.hypot(event.clientX - clickStart.x, event.clientY - clickStart.y) >= DRAG_THRESHOLD) moved = true;
      });
      grip.tabIndex = 0;
      grip.setAttribute("aria-label", t("webLayoutActions"));
      grip.setAttribute("title", t("webLayoutActions"));
      grip.addEventListener("contextmenu", event => {
        event.preventDefault(); event.stopPropagation(); showItemMenu(event, context, position, itemEl);
      });
      grip.addEventListener("click", event => {
        event.preventDefault(); event.stopPropagation();
        const rect = grip.getBoundingClientRect();
        if (!moved) toggleMenu(() => showItemMenu({ x: rect.right + 4, y: rect.top }, context, position, itemEl));
      });
      grip.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault(); event.stopPropagation();
        const rect = grip.getBoundingClientRect();
        toggleMenu(() => showItemMenu({ x: rect.right + 4, y: rect.top }, context, position, itemEl));
      });
    }
  }
  dragFrom.addEventListener("pointerdown", (event) => {
    const target = eventElement(event);
    const onOtherHandle = target !== null
      && target.closest(".vml-handle, .vml-image-actions") !== null
      && target.closest(".vml-item__grip") === null;
    if (event.button !== 0 || onOtherHandle) {
      return;
    }
    if (touchGrip && event.pointerType === "touch" && !target?.closest(".vml-item__grip")) return;
    event.preventDefault();
    // Touch image selection happens on click, so a cancelled drag never opens the toolbar.
    if (item.embed.kind !== "image" || event.pointerType !== "touch") itemEl.focus({ preventScroll: true });
    startDrag(root, itemEl, dragFrom, position, context, event);
  });
}

/**
 * Drags an item. A single item moved sideways within its own row changes its position there, and
 * snaps to left, center and right; anywhere else it moves the item, as the drop indicator shows.
 */
function startDrag(
  root: HTMLElement,
  itemEl: HTMLElement,
  handle: HTMLElement,
  source: ItemPosition,
  context: LayoutContext,
  start: PointerEvent,
): void {
  const doc = root.ownerDocument;
  const row = context.model.rows[source.row];
  const rowEl = itemEl.closest<HTMLElement>(".vml-row");
  const sideways = row?.items.length === 1 && rowEl ? measureSideways(rowEl, itemEl) : null;
  // The floating grip can start inside a move-out zone. Ignore a shaky tap within it.
  const gripBox = start.pointerType === "touch" && row?.items[source.index]?.embed.kind === "image"
    ? eventElement(start)?.closest(".vml-item__grip")?.getBoundingClientRect() : null;
  const ghost = createDragGhost(doc, itemEl.querySelector(".vml-item__media"));
  let dragging = false;
  let drop: DropState | null = null;
  let exit: ExitSide | null = null;
  const exitAt = ({ clientX: x, clientY: y }: PointerEvent): ExitSide | null => {
    if (row?.items[source.index]?.embed.kind !== "image") return null;
    const rect = root.getBoundingClientRect();
    if (x < rect.left || x > rect.right) return null;
    const side = y < rect.top ? "before" : "after";
    const distance = side === "before" ? rect.top - y : y - rect.bottom;
    if (distance < 4 || distance > 64) return null;
    const hit = doc.elementFromPoint(x, y);
    const editor = root.closest(".cm-content");
    if (!editor || !hit || !editor.contains(hit) || hit.closest(".vml-layout")) return null;
    return side;
  };
  let offset: number | null = null;

  const showPosition = (value: number | null): void => {
    if (!row || !rowEl) {
      return;
    }
    rowEl.setCssProps({ "--vml-offset": String(value ?? rowOffset(row)) });
    rowEl.toggleClass("vml-row--positioning", value !== null);
    rowEl.toggleClass("vml-row--snapped", value === 0 || value === 0.5 || value === 1);
  };
  const stop = (): void => {
    itemEl.removeClass("vml-item--dragging");
    root.removeClass("vml-layout--dragging");
    ghost.remove();
    clearDropIndicators(doc);
  };

  trackPointer(handle, start, {
    onMove(event) {
      if (!dragging) {
        if (gripBox && event.clientX >= gripBox.left && event.clientX <= gripBox.right
          && event.clientY >= gripBox.top && event.clientY <= gripBox.bottom) return;
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < DRAG_THRESHOLD) {
          return;
        }
        dragging = true;
        root.addClass("vml-layout--dragging");
      }
      clearDropIndicators(doc);

      exit = null;
      const overOwnText = hasTextColumns(context.model)
        && root.querySelector(".vml-text-editor") === null
        && swapTextTarget(event.clientX, event.clientY, textColumnBoxes(root)) !== null;
      const rowRect = rowEl?.getBoundingClientRect();
      if (sideways && !overOwnText && rowRect && event.clientY >= rowRect.top && event.clientY <= rowRect.bottom) {
        drop = null;
        offset = positionOffset(sideways.left, event.clientX - start.clientX, sideways.free, POSITION_SNAP);
        itemEl.removeClass("vml-item--dragging");
        ghost.hide();
        showPosition(offset);
        return;
      }

      offset = null;
      showPosition(null);
      itemEl.addClass("vml-item--dragging");
      ghost.move(event.clientX, event.clientY);
      drop = findDrop(doc, context.sourcePath, root.closest(".workspace-leaf"), event.clientX, event.clientY, root);
      if (drop) {
        showDropIndicator(drop);
      } else {
        exit = exitAt(event);
        if (exit) {
          root.addClass(exit === "before" ? "vml-exit-before" : "vml-exit-after");
          root.setAttribute("data-vml-drop-label", t(exit === "before" ? "moveOutAbove" : "moveOutBelow"));
        }
      }
    },
    onEnd(event) {
      // Restoring the floating toolbar before hit testing would mask the release point.
      const releasedExit = exit && exitAt(event) === exit ? exit : null;
      stop();
      if (!dragging) {
        return;
      }
      swallowNextClick(doc);
      if (offset !== null) {
        const placed = offset;
        rowEl?.removeClass("vml-row--positioning");
        rowEl?.removeClass("vml-row--snapped");
        // The preview stays until the note re-renders; put it back if nothing was written.
        void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setPosition(context.model, source.row, placed))], context)
          .then((changed) => {
            if (!changed) {
              showPosition(null);
            }
          });
      } else if (drop) {
        void dropItem(context, source, drop);
      } else if (releasedExit) {
        removeFromLayout(context, source, releasedExit);
      }
    },
    onCancel() {
      stop();
      showPosition(null);
    },
  });
}

function setUpWebHeightHandle(itemEl: HTMLElement, position: ItemPosition, context: LayoutContext): void {
  const row = context.model.rows[position.row], item = row.items[position.index];
  const handle = itemEl.createDiv({ cls: "vml-handle vml-web-height-handle", attr: { role: "separator", "aria-label": t("resizeWebHeight"), "aria-orientation": "horizontal" } });
  handle.addEventListener("dblclick", event => {
    event.preventDefault(); event.stopPropagation();
    void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setWebHeight(context.model, position, null))], context);
  });
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const start = webHeight(row, item);
    let height = start;
    handle.addClass("is-active");
    trackPointer(handle, event, {
      onMove(move) {
        height = Math.round(Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, start + move.clientY - event.clientY)));
        itemEl.setCssProps({ "--vml-web-height": `${height}px` });
      },
      onEnd() {
        handle.removeClass("is-active");
        if (height !== start) void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setWebHeight(context.model, position, height))], context);
      },
      onCancel() { handle.removeClass("is-active"); itemEl.setCssProps({ "--vml-web-height": `${start}px` }); },
    });
  });
}

function measureSideways(rowEl: HTMLElement, itemEl: HTMLElement): { left: number; free: number } | null {
  const rowRect = rowEl.getBoundingClientRect();
  const itemRect = itemEl.getBoundingClientRect();
  const free = rowRect.width - itemRect.width;
  return free >= MIN_FREE_SPACE ? { left: itemRect.left - rowRect.left, free } : null;
}

async function dropItem(source: LayoutContext, from: ItemPosition, drop: DropState): Promise<void> {
  if (drop.target.kind === "swapText") {
    const swapEdit = planSwapTextSides(source.block);
    if (swapEdit) {
      await commitEdits(source.app, source.sourcePath, [swapEdit], source);
    }
    return;
  }

  // Within the same layout the item just moves.
  if (drop.context.block.openLine === source.block.openLine) {
    if (drop.target.kind === "besideText") {
      return;
    }
    const moved = moveItem(source.model, from, drop.target);
    if (moved !== source.model) {
      await commitEdits(source.app, source.sourcePath, [planModelEdit(source.block, moved)], source);
    }
    return;
  }

  const taken = removeItem(source.model, from);
  if (!taken) {
    return;
  }
  const sourceEdit = planModelEdit(source.block, taken.model);
  if (drop.target.kind === "besideText") {
    const targetEdit = planAddMediaToTextBlock(drop.context.block, taken.item.embed, drop.target.mediaSide, taken.item);
    if (!targetEdit) {
      new Notice(t("cannotMergeTextMedia"));
      return;
    }
    if (sourceEdit) {
      await commitEdits(source.app, source.sourcePath, [sourceEdit, targetEdit], source);
    }
    return;
  }
  const targetEdit = planModelEdit(drop.context.block, insertItem(drop.context.model, taken.item, drop.target));
  // Both halves or nothing: writing only the removal would lose the embed.
  if (sourceEdit && targetEdit) {
    await commitEdits(source.app, source.sourcePath, [sourceEdit, targetEdit], source);
  }
}

function setUpRow(rowEl: HTMLElement, row: number, context: LayoutContext): void {
  const layoutRow = context.model.rows[row];
  const itemEls = Array.from(rowEl.querySelectorAll<HTMLElement>(".vml-item"));
  if (!layoutRow) {
    return;
  }

  if (layoutRow.items.length === 1) {
    const itemEl = itemEls[0];
    if (itemEl) {
      setUpWidthHandle(rowEl, itemEl, row, rowOffset(layoutRow), context);
    }
    return;
  }

  setUpHeightHandle(rowEl, row, rowHeightForResize(layoutRow), context);
  itemEls.slice(0, -1).forEach((itemEl, index) => setUpColumnHandle(itemEls, itemEl, index, row, context));
}

function singleMediaWidth(itemEl: HTMLElement): number {
  return itemEl.querySelector<HTMLElement>(":scope > .vml-item__media")?.getBoundingClientRect().width || itemEl.getBoundingClientRect().width;
}

/** Capture the initial frame in the same edit as the first independent image resize. */
function fixedImageFrame(model: LayoutModel, item: HTMLElement | undefined): LayoutModel {
  if (!initialImageFrame(model)) return model;
  const root = item?.closest<HTMLElement>(".vml-layout");
  if (!root) return model;
  const { available } = measureFrame(root, root);
  return available > 0 ? setBlockWidth(model, root.getBoundingClientRect().width / available) : model;
}

function setUpWidthHandle(rowEl: HTMLElement, itemEl: HTMLElement, row: number, offset: number, context: LayoutContext): void {
  const handle = itemEl.createDiv({ cls: "vml-handle vml-item__width-handle", attr: { "aria-label": t("resizeWidth"), role: "separator" } });
  // As the width changes, the free space shrinks on both sides in the ratio of the position: the
  // right edge moves by (1 - offset) of the change, the left one by offset. The handle sits on the
  // edge that moves more, so it follows the pointer at no more than twice the rate.
  const onLeft = offset > 0.5;
  handle.toggleClass("vml-item__width-handle--left", onLeft);
  const factor = onLeft ? -1 / offset : 1 / (1 - offset);

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rowWidth = rowEl.getBoundingClientRect().width;
    const startWidth = singleMediaWidth(itemEl);
    if (!(rowWidth > 0 && startWidth > 0)) return;
    const frame = fixedImageFrame(context.model, itemEl);
    const startWidthProp = itemEl.style.getPropertyValue("--vml-item-width");
    const wasSized = itemEl.hasClass("vml-item--sized");
    const wasMaxSized = itemEl.hasClass("vml-item--max-sized");
    const startMaxWidthProp = itemEl.style.getPropertyValue("--vml-item-max-width");
    const restore = (): void => {
      itemEl.toggleClass("vml-item--sized", wasSized);
      itemEl.toggleClass("vml-item--max-sized", wasMaxSized);
      itemEl.setCssProps({ "--vml-item-width": startWidthProp, "--vml-item-max-width": startMaxWidthProp });
    };
    let fraction: number | null = null;
    handle.addClass("is-active");

    trackPointer(handle, event, {
      onMove(move) {
        const delta = (move.clientX - event.clientX) * factor;
        const width = Math.min(rowWidth, Math.max(rowWidth * MIN_SINGLE_WIDTH, startWidth + delta));
        if (delta === 0 || width === startWidth) {
          if (fraction !== null) restore();
          fraction = null;
          return;
        }
        fraction = width / rowWidth;
        itemEl.removeClass("vml-item--max-sized");
        itemEl.addClass("vml-item--sized");
        itemEl.setCssProps({ "--vml-item-max-width": "", "--vml-item-width": `${fraction * 100}%` });
      },
      onEnd() {
        handle.removeClass("is-active");
        if (fraction !== null) {
          void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setSingleWidth(frame, row, round(fraction)))], context)
            .then(changed => { if (!changed) restore(); });
        }
      },
      onCancel() {
        handle.removeClass("is-active");
        restore();
      },
    });
  });
}

function setUpHeightHandle(rowEl: HTMLElement, row: number, fallbackHeight: number, context: LayoutContext): void {
  const handle = rowEl.createDiv({
    cls: "vml-handle vml-row__height-handle",
    attr: { "aria-label": t("resizeRow"), "aria-orientation": "horizontal", role: "separator" },
  });
  const previewWeb = (height: number | null): void => {
    const layoutRow = context.model.rows[row];
    for (const el of Array.from(rowEl.querySelectorAll<HTMLElement>(".vml-item--web"))) {
      const item = layoutRow.items[Number(el.dataset.index)];
      if (item.height == null) el.setCssProps({ "--vml-web-height": `${height ?? webHeight(layoutRow, item)}px` });
    }
  };

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const root = rowEl.closest<HTMLElement>(".vml-layout");
    const storedHeight = context.model.rows[row]?.height ?? null;
    const startHeight = measuredRowMediaHeight(rowEl, fallbackHeight);
    const narrowCapped = rowEl.hasClass("vml-row--proportioned") && storedHeight !== null && startHeight < storedHeight - 1;
    let height = storedHeight;
    const originalHeight = rowEl.style.getPropertyValue("--vml-row-height");
    let moved = false;
    handle.addClass("is-active");
    const restore = (): void => {
      if (root) applySizing(root, context.model);
      else rowEl.setCssProps({ "--vml-row-height": originalHeight });
      previewWeb(null);
    };

    trackPointer(handle, event, {
      onMove(move) {
        moved ||= movedPast(event, move);
        if (!moved) {
          return;
        }
        const dy = move.clientY - event.clientY;
        const target = narrowCapped && storedHeight !== null && dy >= 0
          ? Math.max(storedHeight, startHeight + dy)
          : startHeight + dy;
        // Preview from the painted height even above the storage limit. An out-of-range
        // release restores the automatic height; only a representable height is saved.
        if (storedHeight === null && startHeight > MAX_ROW_HEIGHT && target > MAX_ROW_HEIGHT) {
          height = null;
          if (root) {
            const rows = [...context.model.rows];
            rows[row] = { ...rows[row], height: target };
            applySizing(root, { ...context.model, rows });
          }
          return;
        }
        height = clamp(target, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
        if (root) applySizing(root, setRowHeight(context.model, row, height));
        else rowEl.setCssProps({ "--vml-row-height": `${height}px` });
        previewWeb(height);
      },
      onEnd() {
        handle.removeClass("is-active");
        if (!moved) {
          return;
        }
        if (height === null) {
          restore();
          return;
        }
        const next = setRowHeight(context.model, row, height);
        if (next.rows[row]?.height === storedHeight) {
          restore();
          return;
        }
        void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, next)], context).then((changed) => {
          if (!changed) restore();
        });
      },
      onCancel() {
        handle.removeClass("is-active");
        restore();
      },
    });
  });
}

function setUpColumnHandle(itemEls: HTMLElement[], itemEl: HTMLElement, index: number, row: number, context: LayoutContext): void {
  const handle = itemEl.createDiv({
    cls: "vml-handle vml-item__col-handle",
    attr: { "aria-label": t("resizeColumn"), "aria-orientation": "vertical", role: "separator" },
  });

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const root = itemEl.closest<HTMLElement>(".vml-layout");
    const rowEl = itemEl.closest<HTMLElement>(".vml-row");
    const layoutRow = context.model.rows[row];
    const storedHeight = layoutRow?.height ?? null;
    const startWidths = itemEls.map((el) => el.getBoundingClientRect().width);
    const ratios = rowEl?.hasClass("vml-row--proportioned")
      ? readRowRatios(itemEls, layoutRow?.items.some((item) => item.weight !== null) ?? false)
      : null;
    const availableWidth = ratios ? measureRowAvailableWidth(rowEl, itemEls.length, startWidths) : Number.POSITIVE_INFINITY;
    const startGrow = itemEls.map((el) => el.style.getPropertyValue("--vml-grow"));
    const startWeighted = itemEls.map((el) => el.hasClass("vml-item--weighted"));
    let widths = startWidths;
    let moved = false;
    handle.addClass("is-active");
    const restore = (): void => {
      if (root) applySizing(root, context.model);
      else {
        itemEls.forEach((el, i) => {
          el.setCssProps({ "--vml-grow": startGrow[i] ?? "" });
          el.toggleClass("vml-item--weighted", startWeighted[i] ?? false);
        });
      }
    };

    trackPointer(handle, event, {
      onMove(move) {
        moved ||= movedPast(event, move);
        if (!moved) {
          return;
        }
        const delta = move.clientX - event.clientX;
        widths = ratios
          ? resizeProportionedPair(startWidths, index, delta, MIN_COLUMN_WIDTH, ratios, storedHeight, availableWidth)
          : resizePair(startWidths, index, delta, MIN_COLUMN_WIDTH);
        if (Math.abs((widths[index] ?? 0) - (startWidths[index] ?? 0)) <= 1e-6) {
          restore();
          return;
        }
        if (root) {
          applySizing(root, setWeights(context.model, row, weightsFromWidths(widths)));
        } else {
          itemEls.forEach((el, i) => {
            el.addClass("vml-item--weighted");
            el.setCssProps({ "--vml-grow": String(widths[i] ?? 1) });
          });
        }
      },
      onEnd() {
        handle.removeClass("is-active");
        // Without a drag, the row would silently switch from shares by aspect ratio to fixed widths.
        if (!moved) {
          return;
        }
        if (Math.abs((widths[index] ?? 0) - (startWidths[index] ?? 0)) <= 1e-6) {
          restore();
          return;
        }
        void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setWeights(context.model, row, weightsFromWidths(widths)))], context).then((changed) => {
          if (!changed) restore();
        });
      },
      onCancel() {
        handle.removeClass("is-active");
        restore();
      },
    });
  });
  // Double-clicking puts the row back to its default: however many items it holds, they all share it
  // by aspect ratio again, as column weights are stored for the whole row. The event stops here: the
  // editor would act on it too, and the image below would open in the viewer.
  handle.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, resetWeights(context.model, row))], context);
  });
}

/**
 * The frame around a layout in live preview: its right edge sets the layout's width, its bottom
 * edge scales the height of every row, and its corner scales both, keeping the images' proportions.
 * With text beside the media, its column keeps width/height controls; the outer frame has its own
 * width and corner controls, independent of the media share.
 * A layout of text alone has only its width to set: its height follows its text.
 */
function setUpFrame(root: HTMLElement, context: LayoutContext): void {
  const box = root.querySelector<HTMLElement>(":scope > .vml-layout__media") ?? root;
  // The width handles sit on the edge that moves as the layout grows. A layout floating right, or
  // media with text on their left only, grow to the left; media between two texts grow both ways.
  const align = defaultLayoutAlign();
  const direction = frameResizeDirection(context.model, align);
  const columns = hasTextColumns(context.model);
  const outerDirection = outerFrameResizeDirection(context.model, align);
  const controls: Array<{ box: HTMLElement; edge: FrameEdge; direction: number }> = columns
    ? [
      { box, edge: "right", direction }, { box, edge: "bottom", direction },
      { box: root, edge: "right", direction: outerDirection },
      { box: root, edge: "corner", direction: outerDirection },
    ]
    : (isTextOnly(context.model) ? (["right"] as const) : (["right", "bottom", "corner"] as const)).map(edge => ({ box, edge, direction }));
  for (const { box: target, edge, direction: resizeDirection } of controls) {
    const handle = target.createDiv({
      cls: `vml-handle vml-frame__handle vml-frame__handle--${edge}`,
      attr: { "aria-label": t(FRAME_LABELS[edge]), role: "separator" },
    });
    handle.toggleClass("vml-frame__handle--mirrored", resizeDirection < 0 && edge !== "bottom");
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      resizeBlock(root, target, handle, edge, context, event, resizeDirection);
    });
  }
}

// Seek two paused effects directly. Updating an inherited custom property on each move
// makes Android WebView recalculate styles throughout the media subtree.
function touchScalePreview(root: HTMLElement, handle: HTMLElement, height: number) {
  const flow = !root.parentElement?.hasClass("vml-live-preview--wrap");
  const frame = (scale: number): Keyframe => ({
    transform: `scale(${scale})`,
    ...(flow ? { marginBottom: `${height * (scale - 1)}px` } : {}),
  });
  // One unit of scale maps to one second. No clock-driven interpolation or easing.
  const image = root.animate([frame(0), frame(MAX_SCALE)], { duration: MAX_SCALE * 1000, fill: "both" });
  const grip = handle.animate([{ transform: "scale(0)" }, { transform: `scale(${1 / MIN_SCALE})` }],
    { duration: 1000 / MIN_SCALE, fill: "both" });
  image.pause();
  grip.pause();
  const update = (scale: number): void => {
    image.currentTime = scale * 1000;
    grip.currentTime = 1000 / scale;
  };
  update(1);
  return { update, cancel() { image.cancel(); grip.cancel(); } };
}

/**
 * Resizes the layout by one of its frame's handles. `box` is what the width applies to, and the
 * pointer moves its edge by `direction` times its own distance: negative for a left edge, two for a
 * box that grows both ways.
 */
function resizeBlock(root: HTMLElement, box: HTMLElement, handle: HTMLElement, edge: FrameEdge, context: LayoutContext, start: PointerEvent, direction: number): void {
  const { available, inset } = measureFrame(root, box);
  const rect = box.getBoundingClientRect();
  if (available <= 0 || rect.width <= 0) {
    return;
  }
  const outerColumns = box === root && hasTextColumns(context.model);
  const startWidth = (outerColumns ? effectiveFrameWidth(context.model) : effectiveWidth(context.model)) ?? Math.min(1, rect.width / available);
  const fixed = initialImageFrame(context.model) ? setBlockWidth(context.model, startWidth) : context.model;
  // Keep the ordinary drag limit without forcing an already smaller image up to 20%.
  const minimum = Math.min(MIN_BLOCK_WIDTH, startWidth);
  const rowEls = Array.from(root.querySelectorAll<HTMLElement>(".vml-row"));
  const rowsHeight = rowEls.reduce((sum, rowEl) => sum + rowEl.getBoundingClientRect().height, 0);
  // Single items without a stored width scale from the share of their row they take up now.
  const singleWidths = context.model.rows.map((row, index) => {
    const rowEl = rowEls.find((el) => Number(el.dataset.row) === index);
    const itemEl = rowEl?.querySelector<HTMLElement>(".vml-item");
    const rowWidth = rowEl?.getBoundingClientRect().width ?? 0;
    return row.items.length === 1 && itemEl && rowWidth > 0 ? singleMediaWidth(itemEl) / rowWidth : null;
  });
  const renderedRowHeights = context.model.rows.map((row, index) => {
    if (row.items.length <= 1) return null;
    const rowEl = rowEls.find((el) => Number(el.dataset.row) === index);
    return rowEl?.hasClass("vml-row--proportioned") ? measuredRowMediaHeight(rowEl, rowHeightForResize(row)) : null;
  });

  let next = context.model;
  const touchCorner = edge === "corner" && start.pointerType === "touch" && rowsHeight > 0;
  // Scale the media as one layer. Reserve its changing height without laying out individual images.
  const preview = touchCorner && !outerColumns ? touchScalePreview(root, handle, rowsHeight) : null;
  let releasing = false;
  if (preview) {
    const anchor = direction > 0 ? 1 - 1 / direction : -1 / direction;
    root.setCssProps({
      "--vml-scale-origin": `${anchor * 100}% ${rect.height - rowsHeight}px`,
    });
    root.addClass("vml-layout--scaling");
  }
  const done = (): void => {
    if (preview) {
      preview.cancel();
      root.removeClass("vml-layout--scaling");
      root.setCssProps({ "--vml-scale-origin": "" });
    }
    handle.removeClass("is-active");
    root.removeClass("vml-layout--resizing");
  };
  handle.addClass("is-active");
  root.addClass("vml-layout--resizing");

  let axis: "x" | "y" | null = null;
  trackPointer(handle, start, {
    onMove(move) {
      const travelX = move.clientX - start.clientX;
      const dy = move.clientY - start.clientY;
      // Lock once past touch jitter so diagonal drags cannot flip between two scales.
      if (touchCorner && !axis) {
        if (Math.hypot(travelX, dy) < 4) return;
        axis = Math.abs(dy) > Math.abs(travelX) ? "y" : "x";
      }
      const dx = axis === "y" ? rect.width * dy / rowsHeight : travelX * direction;
      // No effective resize must preserve the original sizing mode, including pixel caps.
      if ((edge === "bottom" ? dy : dx) === 0 && !preview) {
        next = context.model;
      } else if (edge === "right") {
        const width = Math.max(minimum, (rect.width + dx) / available);
        next = outerColumns ? setFrameWidth(context.model, width)
          : keepSingleSizes(fixed, setBlockWidth(fixed, width), available, inset);
        if (initialImageFrame(context.model) && next.width === fixed.width) next = context.model;
      } else if (edge === "bottom") {
        const scale = clamp(rowsHeight > 0 ? (rowsHeight + dy) / rowsHeight : 1, MIN_SCALE, MAX_SCALE);
        next = scale === 1 ? context.model : scaleRows(fixed, scale, singleWidths, scale, renderedRowHeights);
      } else {
        // The layout's width stays within its limits, so the rows scale by the same factor as it.
        const widest = (outerColumns ? 1 : maxBlockWidth(context.model)) / startWidth;
        const scale = clamp((rect.width + dx) / rect.width, Math.max(MIN_SCALE, minimum / startWidth), Math.min(MAX_SCALE, widest));
        if (preview && !releasing) {
          preview.update(scale);
          return;
        }
        next = scale === 1 ? context.model
          : scaleRows((outerColumns ? setFrameWidth : setBlockWidth)(context.model, startWidth * scale), scale, singleWidths, 1, renderedRowHeights);
      }
      applySizing(root, next);
    },
    onEnd(end) {
      releasing = true;
      if (touchCorner) this.onMove(end);
      done();
      if (next === context.model) {
        return;
      }
      void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, next)], context).then((changed) => {
        if (!changed) {
          applySizing(root, context.model);
        }
      });
    },
    onCancel() {
      done();
      if (!preview) applySizing(root, context.model);
    },
  });
}

/** `box` is what the layout's width applies to: the layout, or with text beside the media, their column. */
function measureFrame(root: HTMLElement, box: HTMLElement): FrameMetrics {
  // The width is a share of the layout's container; with text beside the media, of the layout's own content.
  // A stand-in's layout sits in a container of its own, as wide as the one its widget would be.
  const container = root.closest<HTMLElement>(".vml-wrap-proxy") ?? root.parentElement;
  const available = box === root ? (container?.getBoundingClientRect().width ?? 0) : contentWidth(root);
  const inset = Math.max(0, box.getBoundingClientRect().width - contentWidth(box));
  return { available, inset };
}

/** Measures the actually painted media height of a proportioned multi-item row so resizing starts without a jump. */
function measuredRowMediaHeight(rowEl: HTMLElement, fallback: number): number {
  if (!rowEl.hasClass("vml-row--proportioned")) {
    return fallback;
  }
  const frames = Array.from(rowEl.querySelectorAll<HTMLElement>(":scope > .vml-item > .vml-media-frame, :scope > .vml-item > .vml-item__media"));
  const heights = frames.map((el) => el.getBoundingClientRect().height).filter((height) => height > 0);
  return heights.length > 0 ? Math.max(...heights) : fallback;
}

function readRowRatios(itemEls: readonly HTMLElement[], hasWeights: boolean): number[] | null {
  const ratios: number[] = [];
  for (const itemEl of itemEls) {
    const ratio = readItemMediaRatio(itemEl, hasWeights);
    if (ratio === null) {
      return null;
    }
    ratios.push(ratio);
  }
  return ratios;
}

function readItemMediaRatio(itemEl: HTMLElement, hasWeights: boolean): number | null {
  const media = itemEl.querySelector<HTMLElement>(".vml-item__media");
  if (media) {
    const diagramRatio = Number.parseFloat(media.style.getPropertyValue("--vml-diagram-ratio"));
    if (Number.isFinite(diagramRatio) && diagramRatio > 0) {
      return diagramRatio;
    }
    if (media.tagName === "IMG") {
      const img = media as HTMLImageElement;
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        return img.naturalWidth / img.naturalHeight;
      }
    } else if (media.tagName === "VIDEO") {
      const video = media as HTMLVideoElement;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        return video.videoWidth / video.videoHeight;
      }
    }
    const attrW = Number(media.getAttribute("width"));
    const attrH = Number(media.getAttribute("height"));
    if (Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0) {
      return attrW / attrH;
    }
  }
  if (!hasWeights) {
    const frame = itemEl.querySelector<HTMLElement>(".vml-media-frame");
    const frameRatio = frame ? Number.parseFloat(frame.style.getPropertyValue("--vml-frame-ratio")) : Number.NaN;
    if (Number.isFinite(frameRatio) && frameRatio > 0) {
      return frameRatio;
    }
  }
  return null;
}

function measureRowAvailableWidth(rowEl: HTMLElement | null, count: number, startWidths: readonly number[]): number {
  const parent = rowEl?.parentElement;
  if (!parent) {
    return Number.POSITIVE_INFINITY;
  }
  const cw = contentWidth(parent);
  const parentWidth = cw > 0 ? cw : parent.getBoundingClientRect().width;
  if (!(parentWidth > 0)) {
    return Number.POSITIVE_INFINITY;
  }
  const sum = startWidths.reduce((total, width) => total + width, 0);
  return Math.max(sum, parentWidth - (count - 1) * MULTI_ROW_GAP);
}

/** Whether a divider has gone far enough to be a drag rather than a click. */
function movedPast(start: PointerEvent, move: PointerEvent): boolean {
  return Math.hypot(move.clientX - start.clientX, move.clientY - start.clientY) >= RESIZE_THRESHOLD;
}

function showItemMenu(
  at: MouseEvent | { x: number; y: number },
  context: LayoutContext,
  position: ItemPosition,
  itemEl?: HTMLElement,
): Menu | null {
  const row = context.model.rows[position.row];
  const item = row?.items[position.index];
  if (!row || !item) {
    return null;
  }

  const menu = new Menu();
  addSourceItem(menu, context);
  if (row.items.length === 1 && (row.width !== null || row.maxWidthPx !== null)) {
    menu.addItem(entry => entry.setTitle(t("resetImageSize")).setIcon("rotate-ccw").setSection("vml-size").onClick(() => {
      const frame = fixedImageFrame(context.model, itemEl);
      void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, resetSingleSize(frame, position.row))], context);
    }));
  }
  if (item.embed.kind === "web") menu.addItem(entry => entry.setTitle(t("resetWebHeight")).setIcon("rotate-ccw")
    .setSection("vml-size").onClick(() => {
      void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setWebHeight(context.model, position, null))], context);
    }));
  // Each group has its own section: Obsidian separates sections and lists these before the file
  // actions added at the end.
  menu.addItem((entry) => entry.setTitle(t("editCaption")).setIcon("text").setSection("vml-caption").onClick(() => {
    const currentAlign = row.captionAlign ?? "left";
    const currentText = item.caption?.trim() ? item.caption : "";
    const alt = !currentText && altCaptions() ? altCaption(item.embed) : null;
    new CaptionModal(context.app, { text: currentText, align: currentAlign, scale: item.captionScale ?? null }, ({ text, align, scale }) => {
      let model = setCaption(context.model, position, text, scale);
      if (align !== currentAlign) {
        model = setCaptionAlign(model, position.row, align);
      }
      void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, model)], context);
    }, undefined, alt === null ? undefined : t("captionAltPlaceholder", { text: alt })).open();
  }));
  addBlockCaptionItem(menu, context);

  // Alignment only means something for a row with a single item.
  if (row.items.length === 1) {
    const choices = [["left", "alignLeft", "align-left"], ["center", "alignCenter", "align-center"], ["right", "alignRight", "align-right"]] as const;
    for (const [align, label, icon] of choices) {
      menu.addItem((entry) => entry
        .setTitle(t(label))
        .setIcon(icon)
        .setSection("vml-align")
        .setChecked(row.offset === null && (row.align ?? "center") === align)
        .onClick(() => {
          void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setAlign(context.model, position.row, align))], context);
        }));
    }
  }

  // The whole layout floats to one side with the note's text wrapping around it, or stands alone.
  // A layout with text beside its media does not float.
  if (!hasTextColumns(context.model)) {
    addWrapItems(menu, context, "wrapLeft", "wrapRight");
  }

  // Text beside the media lines up with them at the top, in the middle or at the bottom.
  if (hasTextColumns(context.model)) {
    addTextLayoutItem(menu, context);
    addSwapTextSidesItem(menu, context);
    addDetachTextItems(menu, context);
    const aligns = [["top", "textTop", "align-vertical-justify-start"], ["center", "textCenter", "align-vertical-justify-center"], ["bottom", "textBottom", "align-vertical-justify-end"]] as const;
    for (const [valign, label, icon] of aligns) {
      menu.addItem((entry) => entry
        .setTitle(t(label))
        .setIcon(icon)
        .setSection("vml-valign")
        .setChecked((context.model.valign ?? "top") === valign)
        .onClick(() => {
          void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setValign(context.model, valign))], context);
        }));
    }
  }

  // A narrow layout that stands alone sits on the left, in the middle or on the right.
  if (placeable(context.model)) {
    const places = [[null, "placeDefault", "settings"], ["left", "placeLeft", "align-start-vertical"], ["center", "placeCenter", "align-center-vertical"], ["right", "placeRight", "align-end-vertical"]] as const;
    for (const [align, label, icon] of places) {
      menu.addItem((entry) => entry
        .setTitle(t(label))
        .setIcon(icon)
        .setSection("vml-place")
        .setChecked(context.model.frameOffset === null && context.model.align === align)
        .onClick(() => {
          void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setTextLayout(context.model, { align }))], context);
        }));
    }
  }

  // Text beside the media is typed right in the layout. A wrapped layout has to stop wrapping first:
  // text beside its media would stop it floating as the first letter is typed.
  const { editText } = context;
  if (editText && canAddText(context.model)) {
    const sides = [["left", "addTextLeft", "panel-left-open"], ["right", "addTextRight", "panel-right-open"]] as const;
    for (const [side, label, icon] of sides) {
      if ((side === "left" ? context.block.leftText : context.block.rightText) === null) {
        // Once the menu has closed: a submenu still opening loads its keys (Enter among them) a moment
        // later, above those of a text box opened right away (docs/DESIGN.md, section 4.2).
        menu.addItem((entry) => entry.setTitle(t(label)).setIcon(icon).setSection("vml-text").onClick(() => {
          window.setTimeout(() => editText(side), 0);
        }));
      }
    }
  }

  const media = item.embed.kind === "mermaid" ? null : resolveMedia(context.app, item.embed, context.sourcePath);
  const win = itemEl?.ownerDocument?.defaultView ?? undefined;
  if (item.embed.kind === "image" && media) {
    const mediaEl = itemEl?.querySelector<HTMLElement>(".vml-item__media") ?? null;
    const imgEl = mediaEl && mediaEl.tagName === "IMG" ? (mediaEl as HTMLImageElement) : null;
    menu.addItem((entry) => entry.setTitle(t("copyImage")).setIcon("copy").setSection("vml-copy").onClick(() => {
      void copyImageBitmap(context.app, { file: media.file, url: liveMediaUrl(media.url, media.file?.path), imgEl }, win);
    }));
  }
  menu.addItem((entry) => entry.setTitle(t("copyEmbed")).setIcon("clipboard-copy").setSection("vml-copy").onClick(() => {
    void copyEmbedText(item, win);
  }));

  menu.addItem(entry => entry.setTitle(t("moveOut")).setIcon("log-out").setSection("vml-move")
    .onClick(() => removeFromLayout(context, position, "after")));
  if (item.embed.kind === "image") {
    menu.addItem(entry => entry.setTitle(t("deleteImageEmbed")).setIcon("trash-2").setSection("vml-move")
      .onClick(() => removeFromLayout(context, position, "delete")));
  }

  // Obsidian's own actions for the media file, as on any link: reveal it in the file list or the
  // system's file manager, open it, copy its path, and whatever other plugins add.
  if (media?.file) {
    context.app.workspace.trigger("file-menu", menu, media.file, "link-context-menu");
  }

  if ("clientX" in at) {
    menu.showAtMouseEvent(at);
  } else {
    menu.showAtPosition(at);
  }
  return menu;
}

/**
 * The lines around the block in the note as the editor holds it now. A widget is only kept while its
 * block stays on the same lines, so the block's own line numbers still apply. Only shapes the blank
 * lines written around a moved embed; the write itself is validated against the block's source.
 */
function linesAround(context: LayoutContext): LinesAround {
  const doc = context.view?.state.doc;
  const { openLine, closeLine } = context.block;
  if (!doc || closeLine + 1 > doc.lines) {
    return {};
  }
  return {
    before: openLine > 0 ? doc.line(openLine).text : undefined,
    after: closeLine + 2 <= doc.lines ? doc.line(closeLine + 2).text : undefined,
  };
}

/** Whether a layout stands alone and is narrower than the note, so its place across the note shows. */
function placeable(model: LayoutModel): boolean {
  return model.wrap === null && hasFrameWidth(model);
}

/** Opens the settings of the layout's text: columns, alignment, size and the layout's place. */
function addTextLayoutItem(menu: Menu, context: LayoutContext): void {
  menu.addItem((entry) => entry.setTitle(t("textLayout")).setIcon("type").setSection("vml-text-layout").onClick(() => {
    const options = { layout: textLayoutOf(context.model), columns: isTextOnly(context.model), placeable: placeable(context.model) };
    const count = options.columns ? splitTextColumns(context.model.text.left ?? "").columns.length : 1;
    new TextLayoutModal(context.app, { ...options, manualColumns: count > 1 ? count : undefined }, (layout) => {
      void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setTextLayout(context.model, layout))], context);
    }).open();
  }));
}

/** Floats the whole layout to one side with the note's text wrapping around it, or lets it stand alone. */
function addWrapItems(menu: Menu, context: LayoutContext, left: MessageKey, right: MessageKey): void {
  const wraps = [[null, "wrapNone", "square"], ["left", left, "panel-left"], ["right", right, "panel-right"]] as const;
  for (const [side, label, icon] of wraps) {
    menu.addItem((entry) => entry
      .setTitle(t(label))
      .setIcon(icon)
      .setSection("vml-wrap")
      .setChecked(context.model.wrap === side)
      .onClick(() => {
        void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, setWrap(context.model, side))], context);
      }));
  }
}

/**
 * The menu of a layout of text alone, on its frame and its text (a click on the text types in it):
 * text wrapping, and taking the layout away while its text stays.
 */
function setUpTextBlockMenu(root: HTMLElement, context: LayoutContext): void {
  root.addEventListener("contextmenu", (event) => {
    // The column's editor has a menu of its own.
    if (eventElement(event)?.closest(".vml-text-editor")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    addSourceItem(menu, context);
    addWrapItems(menu, context, "textWrapLeft", "textWrapRight");
    addTextLayoutItem(menu, context);
    menu.addItem((entry) => entry.setTitle(t("unwrapText")).setIcon("log-out").setSection("vml-move").onClick(() => {
      void commitEdits(context.app, context.sourcePath, [planUnwrap(context.block)], context);
    }));
    menu.showAtMouseEvent(event);
  });
}

/** Replace size handles with captured dimensions; media/menu listeners retain their shared context. */
export function refreshSizingHandles(root: HTMLElement, context: LayoutContext): void {
  for (const handle of Array.from(root.querySelectorAll(".vml-row__height-handle, .vml-item__col-handle, .vml-item__width-handle, .vml-web-height-handle, .vml-frame__handle"))) handle.remove();
  for (const row of Array.from(root.querySelectorAll<HTMLElement>(".vml-row"))) setUpRow(row, Number(row.dataset.row), context);
  for (const item of Array.from(root.querySelectorAll<HTMLElement>(".vml-item--web"))) {
    setUpWebHeightHandle(item, { row: Number(item.closest<HTMLElement>(".vml-row")?.dataset.row), index: Number(item.dataset.index) }, context);
  }
  setUpFrame(root, context);
}

function addSourceItem(menu: Menu, context: LayoutContext): void {
  const editSource = context.editSource;
  if (editSource) menu.addItem(entry => entry.setTitle(t("editSource")).setIcon("code")
    .setSection("vml-source").onClick(editSource));
}

function addBlockCaptionItem(menu: Menu, context: LayoutContext): void {
  menu.addItem(entry => entry.setTitle(t("editBlockCaption")).setIcon("text").setSection("vml-caption").onClick(() => {
    const initial = context.model.caption ?? { text: "", align: "center", scale: null };
    new CaptionModal(context.app, initial, caption => {
      const model = setBlockCaption(context.model, caption);
      void commitEdits(context.app, context.sourcePath, [planModelEdit(context.block, model)], context);
    }, t("blockCaptionTitle")).open();
  }));
}

function addSwapTextSidesItem(menu: Menu, context: LayoutContext): void {
  menu.addItem((entry) => entry.setTitle(t("swapTextMedia")).setIcon("arrow-left-right").setSection("vml-text").onClick(() => {
    void commitEdits(context.app, context.sourcePath, [planSwapTextSides(context.block)], context);
  }));
}

function addDetachTextItems(menu: Menu, context: LayoutContext, side?: TextSide | null): void {
  const hasLeft = context.block.leftText !== null;
  const hasRight = context.block.rightText !== null;
  const add = (targetSide: TextSide, label: MessageKey): void => {
    const icon = targetSide === "left" ? "panel-left-close" : "panel-right-close";
    menu.addItem((entry) => entry.setTitle(t(label)).setIcon(icon).setSection("vml-text").onClick(() => {
      const edits = planDetachTextColumn(context.block, targetSide, targetSide === "left" ? "before" : "after");
      if (edits) {
        void commitEdits(context.app, context.sourcePath, edits, context);
      }
    }));
  };

  if (side === "left" && hasLeft) {
    add("left", "detachText");
    return;
  }
  if (side === "right" && hasRight) {
    add("right", "detachText");
    return;
  }
  if (hasLeft && hasRight) {
    add("left", "detachTextLeft");
    add("right", "detachTextRight");
  } else if (hasLeft) {
    add("left", "detachText");
  } else if (hasRight) {
    add("right", "detachText");
  }
}

function setUpLayoutMenu(root: HTMLElement, context: LayoutContext): void {
  root.addEventListener("contextmenu", event => {
    const target = eventElement(event);
    if (event.defaultPrevented || target?.closest(".vml-text-editor")) return;
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    addSourceItem(menu, context);
    if (context.model.rows.length > 0 && isEditable(context.block)) addBlockCaptionItem(menu, context);
    if (hasTextColumns(context.model) && isEditable(context.block)) {
      const textEl = target?.closest<HTMLElement>(".vml-layout__text");
      const clickedSide: TextSide | null = textEl?.dataset.side === "left"
        ? "left"
        : textEl?.dataset.side === "right"
          ? "right"
          : null;
      addTextLayoutItem(menu, context);
      addSwapTextSidesItem(menu, context);
      addDetachTextItems(menu, context, clickedSide);
    }
    menu.showAtMouseEvent(event);
  });
}

function isEditableTarget(target: Element | null): boolean {
  if (!target) {
    return false;
  }
  if (target.closest("input, textarea, select, iframe, .vml-text-editor")) {
    return true;
  }
  if ((target as HTMLElement).isContentEditable === true) {
    return true;
  }
  const nearestEditable = target.closest("[contenteditable]");
  if (!nearestEditable) {
    return false;
  }
  const value = nearestEditable.getAttribute("contenteditable")?.toLowerCase();
  return value !== "false" && value !== "inherit";
}

function contentWidth(el: HTMLElement): number {
  const view = el.ownerDocument?.defaultView;
  const style = view?.getComputedStyle ? view.getComputedStyle(el) : getComputedStyle(el);
  return el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
