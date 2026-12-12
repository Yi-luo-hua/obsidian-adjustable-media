import {
  DEFAULT_ROW_HEIGHT,
  DEFAULT_WRAP_WIDTH,
  DEFAULT_EMBEDS_PER_ROW,
  MAX_ROW_HEIGHT,
  MAX_WRAP_SKIP,
  MAX_WRAP_WIDTH,
  MIN_BLOCK_WIDTH,
  MAX_COLUMN_GAP,
  MAX_TEXT_COLUMNS,
  MAX_TEXT_SIZE,
  MIN_ROW_HEIGHT,
  MIN_SINGLE_WIDTH,
  MIN_TEXT_SIZE,
  hasTextColumns as blockHasTextColumns,
  isRemoteTarget,
  readBlockAlign,
  readBlockCaption,
  readBlockSkip,
  readBlockType,
  readBlockValign,
  readBlockWidth,
  readBlockWrap,
  readColumnGap,
  readOffset,
  readRowMeta,
  readTextColumns,
  readTextJustify,
  readTextSize,
  type Align,
  type CaptionAlign,
  type CaptionScale,
  type CaptionSettings,
  type TextAlign,
  type TextJustify,
  type V2Block,
  type V2Embed,
  type V2Meta,
  type V2RowMeta,
  type V2Text,
  type WrapSide,
} from "../format/v2.ts";

/**
 * Editable layout model built from a v2 block.
 *
 * Settings are null when the note does not set them, so writing a model back records only what
 * the user actually changed and the opening comment stays short. Every operation returns a new
 * model; embeds travel with their items verbatim.
 */

export interface LayoutItem {
  embed: V2Embed;
  /** Web viewport height; null/absent follows its row, then the original frame height. */
  height?: number | null;
  /** Column weight; null means an equal share. */
  weight: number | null;
  caption: string | null;
  captionScale?: CaptionScale | null;
}

/** Size/position settings can update existing media; content and other presentation need a redraw. */
export function onlySizingDiffers(before: LayoutModel, after: LayoutModel): boolean {
  const content = (model: LayoutModel): unknown => {
    const { width: _width, imageFrame: _imageFrame, frameWidth: _frameWidth, align: _align, frameOffset: _frameOffset, rows, ...rest } = model;
    return { ...rest, rows: rows.map(row => {
      const { height: _height, width: _rowWidth, maxWidthPx: _maxWidthPx, align: _rowAlign, offset: _offset, items, ...settings } = row;
      return { ...settings, items: items.map(({ weight: _weight, height: _height, ...item }) => item) };
    }) };
  };
  return JSON.stringify(content(before)) === JSON.stringify(content(after));
}

export interface LayoutRow {
  items: LayoutItem[];
  height: number | null;
  /** Share of the container width; single-item rows only. */
  width: number | null;
  maxWidthPx: number | null;
  /** Single-item rows only. */
  align: Align | null;
  /** Free horizontal position, 0 (left) to 1 (right); single-item rows only, overrides align. */
  offset: number | null;
  captionAlign: CaptionAlign | null;
  /** Row keys this version does not understand, written back unchanged. */
  extra: V2RowMeta;
}

/** Text written in the block beside its media, drawn as Markdown. */
export interface LayoutText {
  /** The lines before the first row, shown left of the media; in a layout without media, all of its text. */
  left: string | null;
  /** The lines after the last row, shown right of the media. */
  right: string | null;
}

export interface LayoutModel {
  version?: 3;
  rows: LayoutRow[];
  /** Caption belonging to the entire media layout. */
  caption: CaptionSettings | null;
  /**
   * The block's share of the container width, taken by its media, or by its text in a layout without
   * media; null means full width, or DEFAULT_WRAP_WIDTH with text beside the layout (wrapped, or
   * written in the block beside its media).
   */
  width: number | null;
  /** New single images may start narrower than the usual frame minimum. */
  imageFrame?: boolean;
  /** Overall width of a media-and-text layout; its media share stays in width. */
  frameWidth: number | null;
  /** The side the layout floats to, with the note's text wrapping around it; null means no wrapping. */
  wrap: WrapSide | null;
  /** How many lines below its place a wrapped layout starts; null starts it right there. */
  skip: number | null;
  /** Text beside the media. A layout with text beside its media does not float; one with text and no media does. */
  text: LayoutText;
  /** How that text lines up with the media; null means at the top. */
  valign: TextAlign | null;
  /** Whether all of the block is text, media lines included: a layout of text with figures in it. */
  allText: boolean;
  /** How the text of a layout without media flows: through this many columns; null means one. */
  cols: number | null;
  /** The space between those columns, in em; null means DEFAULT_COLUMN_GAP. */
  gap: number | null;
  /** How the lines of the layout's text line up across it; null means left. */
  textAlign: Exclude<TextJustify, "left"> | null;
  /** The size of the layout's text relative to the note's; null means the same. */
  size: number | null;
  /** Where a narrow, non-floating layout sits; null follows the plugin setting. */
  align: Align | null;
  /** Free horizontal position of that layout, from 0 (left) to 1 (right); overrides align. */
  frameOffset: number | null;
  extra: Record<string, unknown>;
}

export interface ItemPosition {
  row: number;
  index: number;
}

export type MoveTarget =
  | { kind: "beside"; position: ItemPosition; side: "before" | "after" }
  /** A new row inserted before `beforeRow`, counted before the move; `rows.length` appends. */
  | { kind: "newRow"; beforeRow: number };

const ALIGN_OFFSETS: ReadonlyArray<readonly [Align, number]> = [["left", 0], ["center", 0.5], ["right", 1]];

export function modelFromBlock(block: V2Block): LayoutModel {
  const { width, imageFrame, frameWidth, wrap, skip, valign, type, cols, gap, textAlign, size, align, frameOffset, caption, ...rest } = block.meta.extra;
  // A layout with text beside its media does not float; its wrap settings are kept as written.
  const columns = blockHasTextColumns(block);
  const fitted = imageFrame === true && !columns && !readBlockWrap(wrap) && block.rows.length === 1
    && block.rows[0].embeds.length === 1 && block.rows[0].embeds[0].kind === "image";
  const extra = columns ? { ...definedOnly({ wrap, skip }), ...rest } : rest;
  return {
    ...(block.meta.version === 3 ? { version: 3 as const } : {}),
    rows: block.rows.map((row, rowIndex) => {
      const settings = readRowMeta(block.meta.rows[rowIndex] ?? {}, row.embeds.length);
      const { heights, ...extra } = settings.extra;
      const validHeights = Array.isArray(heights) && heights.length === row.embeds.length
        && heights.every(value => value === null || (typeof value === "number" && Number.isFinite(value)));
      return {
        items: row.embeds.map((embed, index) => ({
          embed,
          ...(embed.kind === "web" ? { height: validHeights && typeof heights[index] === "number" ? clampHeight(heights[index]) : null } : {}),
          weight: settings.widths?.[index] ?? null,
          caption: settings.captions?.[index] ?? null,
          captionScale: settings.captionScales?.[index] ?? null,
        })),
        height: settings.height,
        width: settings.width,
        maxWidthPx: settings.width !== null ? null : settings.maxWidthPx,
        align: settings.align,
        offset: settings.offset,
        captionAlign: settings.captionAlign,
        extra: heights === undefined || row.embeds.some(embed => embed.kind === "web") ? extra : settings.extra,
      };
    }),
    caption: readBlockCaption(caption),
    ...(fitted ? { imageFrame: true } : {}),
    width: readBlockWidth(width, fitted ? MIN_SINGLE_WIDTH : MIN_BLOCK_WIDTH),
    frameWidth: readBlockWidth(frameWidth),
    wrap: columns ? null : readBlockWrap(wrap),
    skip: columns ? null : readBlockSkip(skip),
    text: { left: markdownOf(block.leftText), right: markdownOf(block.rightText) },
    valign: readBlockValign(valign),
    allText: readBlockType(type) !== null,
    cols: readTextColumns(cols),
    gap: readColumnGap(gap),
    textAlign: readTextJustify(textAlign),
    size: readTextSize(size),
    align: readBlockAlign(align),
    frameOffset: readOffset(frameOffset),
    extra,
  };
}

function markdownOf(text: V2Text | null): string | null {
  return text === null ? null : text.lines.join("\n");
}

/** Whether the layout has text: beside its media, or on its own. */
export function hasText(model: LayoutModel): boolean {
  return model.text.left !== null || model.text.right !== null;
}

/** Whether the layout is text alone, without media: one column that may float like media. */
export function isTextOnly(model: LayoutModel): boolean {
  return model.rows.length === 0 && hasText(model);
}

/** Whether the layout has text in columns beside its media. Such a layout does not float. */
export function hasTextColumns(model: LayoutModel): boolean {
  return model.rows.length > 0 && hasText(model);
}

/**
 * Whether text can be added beside the layout's media. Text beside media stops a layout from
 * floating, so a wrapped layout would change shape under the first letter typed, and its text editor
 * with it; it has to stop wrapping first.
 */
export function canAddText(model: LayoutModel): boolean {
  return model.rows.length > 0 && model.wrap === null;
}

export function metaFromModel(model: LayoutModel): V2Meta {
  const mediaItems = model.version === 3 || model.rows.some((row) => row.items.some((item) => item.embed.kind === "mermaid" || item.embed.kind === "web"));
  const { caption } = model;
  const imageFrame = isImageFrame(model);
  const width = model.width !== null && model.width < MIN_BLOCK_WIDTH && !imageFrame ? null : model.width;
  return {
    ...(mediaItems ? { version: 3 as const } : {}),
    rows: model.rows.map((row) => {
      const single = row.items.length === 1;
      const meta: V2RowMeta = { ...row.extra };
      if (mediaItems) meta.items = row.items.length;
      if (row.items.some(item => item.height != null)) meta.heights = row.items.map(item => item.height ?? null);
      if (row.height !== null) {
        meta.height = row.height;
      }
      if (!single && row.items.some((item) => item.weight !== null)) {
        meta.widths = row.items.map((item) => item.weight ?? 1);
      }
      if (single && row.width !== null) {
        meta.width = row.width;
      } else if (single && row.maxWidthPx !== null) {
        meta.maxWidthPx = row.maxWidthPx;
      }
      if (single && row.offset !== null) {
        meta.offset = row.offset;
      } else if (single && row.align !== null) {
        meta.align = row.align;
      }
      if (row.items.some((item) => item.caption !== null)) {
        meta.captions = row.items.map((item) => item.caption);
      }
      if (row.items.some((item) => item.captionScale != null)) {
        meta.captionScales = row.items.map((item) => item.captionScale ?? null);
      }
      if (row.captionAlign !== null) {
        meta.captionAlign = row.captionAlign;
      }
      return meta;
    }),
    extra: {
      ...(mediaItems ? { kind: "media" } : {}),
      ...(imageFrame ? { imageFrame: true } : {}),
      ...(width === null ? {} : { width }),
      ...(model.frameWidth === null ? {} : { frameWidth: model.frameWidth }),
      ...(model.wrap === null ? {} : { wrap: model.wrap }),
      // Without wrapping, skip means nothing; without text beside the media, neither does valign.
      ...(model.wrap === null || model.skip === null ? {} : { skip: model.skip }),
      ...(model.valign === null || !hasTextColumns(model) ? {} : { valign: model.valign }),
      ...(model.allText ? { type: "text" } : {}),
      ...(model.cols === null ? {} : { cols: model.cols }),
      ...(model.cols === null || model.gap === null ? {} : { gap: model.gap }),
      ...(model.textAlign === null ? {} : { textAlign: model.textAlign }),
      ...(model.size === null ? {} : { size: model.size }),
      ...(model.align === null ? {} : { align: model.align }),
      ...(model.frameOffset === null ? {} : { frameOffset: model.frameOffset }),
      ...(caption === null ? {} : { caption: {
        text: caption.text,
        ...(caption.align === "center" ? {} : { align: caption.align }),
        ...(caption.scale === null ? {} : { scale: caption.scale }),
      } }),
      ...model.extra,
    },
  };
}

export function rowEmbeds(model: LayoutModel): V2Embed[][] {
  return model.rows.map((row) => row.items.map((item) => item.embed));
}

/** Where a single item sits, from 0 (left) to 1 (right). */
export function rowOffset(row: LayoutRow): number {
  const align = row.align ?? "center";
  return row.offset ?? ALIGN_OFFSETS.find(([name]) => name === align)?.[1] ?? 0.5;
}

/** Where a narrow, non-floating layout sits across its container. */
export function frameOffset(model: LayoutModel, defaultAlign: Align = "left"): number {
  return model.frameOffset ?? ALIGN_OFFSETS.find(([name]) => name === (model.align ?? defaultAlign))?.[1] ?? 0;
}

/** Use the existing alignment setting for the three exact alignments. */
export function setFramePosition(model: LayoutModel, offset: number): LayoutModel {
  const value = round(Math.min(1, Math.max(0, offset)));
  const preset = ALIGN_OFFSETS.find(([, at]) => at === value)?.[0];
  return { ...model, align: preset ?? null, frameOffset: preset ? null : value };
}

export function moveItem(model: LayoutModel, source: ItemPosition, target: MoveTarget): LayoutModel {
  const rows = cloneRows(model.rows);
  const sourceRow = rows[source.row];
  const item = sourceRow?.items[source.index];
  if (!sourceRow || !item) {
    return model;
  }

  if (target.kind === "beside") {
    const targetRow = rows[target.position.row];
    if (!targetRow?.items[target.position.index]) {
      return model;
    }
    if (target.position.row === source.row && target.position.index === source.index) {
      return model;
    }

    const capacity = Math.max(DEFAULT_EMBEDS_PER_ROW, targetRow.items.length);
    sourceRow.items.splice(source.index, 1);
    let index = target.position.index;
    if (targetRow === sourceRow && source.index < index) {
      index -= 1;
    }
    // A weight only means something relative to its own row.
    const moved = targetRow === sourceRow ? item : { ...item, weight: averageWeight(targetRow) };
    insertBeside(rows, target.position.row, index + (target.side === "after" ? 1 : 0), moved, capacity);
  } else {
    const alreadyAlone = sourceRow.items.length === 1
      && (target.beforeRow === source.row || target.beforeRow === source.row + 1);
    if (alreadyAlone) {
      return model;
    }

    sourceRow.items.splice(source.index, 1);
    const beforeRow = Math.min(Math.max(target.beforeRow, 0), rows.length);
    rows.splice(beforeRow, 0, { ...rowLike(sourceRow), items: [{ ...item, weight: null }] });
  }

  return { ...model, rows: rows.filter((row) => row.items.length > 0) };
}

/** Takes an item out of the layout; the caller decides where it goes next. */
export function removeItem(model: LayoutModel, position: ItemPosition): { model: LayoutModel; item: LayoutItem } | null {
  const rows = cloneRows(model.rows);
  const [item] = rows[position.row]?.items.splice(position.index, 1) ?? [];
  if (!item) {
    return null;
  }
  return { model: { ...model, rows: rows.filter((row) => row.items.length > 0) }, item };
}

/** Adds an item taken from another layout or from a plain line, e.g. one dragged in. */
export function insertItem(model: LayoutModel, item: LayoutItem, target: MoveTarget, limit = DEFAULT_EMBEDS_PER_ROW): LayoutModel {
  const rows = cloneRows(model.rows);

  if (target.kind === "beside") {
    const targetRow = rows[target.position.row];
    if (!targetRow?.items[target.position.index]) {
      return model;
    }
    const inserted = { ...item, weight: averageWeight(targetRow) };
    const capacity = Math.max(limit, targetRow.items.length);
    insertBeside(rows, target.position.row, target.position.index + (target.side === "after" ? 1 : 0), inserted, capacity);
  } else {
    const beforeRow = Math.min(Math.max(target.beforeRow, 0), rows.length);
    rows.splice(beforeRow, 0, {
      items: [{ ...item, weight: null }],
      height: null,
      width: null,
      maxWidthPx: null,
      align: null,
      offset: null,
      captionAlign: null,
      extra: {},
    });
  }

  return { ...model, rows };
}

export function setRowHeight(model: LayoutModel, rowIndex: number, height: number): LayoutModel {
  if (!Number.isFinite(height)) {
    return model;
  }
  return updateRow(model, rowIndex, (row) => ({ ...row, height: clampHeight(height) }));
}

export function setWebHeight(model: LayoutModel, position: ItemPosition, height: number | null): LayoutModel {
  if (model.rows[position.row]?.items[position.index]?.embed.kind !== "web" || (height !== null && !Number.isFinite(height))) return model;
  return updateRow(model, position.row, row => ({ ...row, items: row.items.map((item, index) =>
    index === position.index ? { ...item, height: height === null ? null : clampHeight(height) } : item) }));
}

export function webHeight(row: LayoutRow, item: LayoutItem): number {
  return item.height ?? row.height ?? item.embed.nativeHeight ?? DEFAULT_ROW_HEIGHT;
}

/** Row resizing starts at the current media viewport height, excluding captions and toolbars. */
export function rowHeightForResize(row: LayoutRow): number {
  return row.height ?? Math.max(...row.items.map(item => item.embed.kind === "web" ? webHeight(row, item) : DEFAULT_ROW_HEIGHT));
}

export function setWeights(model: LayoutModel, rowIndex: number, weights: readonly number[]): LayoutModel {
  const row = model.rows[rowIndex];
  const valid = row !== undefined
    && weights.length === row.items.length
    && weights.every((weight) => Number.isFinite(weight) && weight > 0);
  if (!valid) {
    return model;
  }
  return updateRow(model, rowIndex, (current) => ({
    ...current,
    items: current.items.map((item, index) => ({ ...item, weight: weights[index] ?? item.weight })),
  }));
}

export function resetSingleSize(model: LayoutModel, rowIndex: number): LayoutModel {
  const row = model.rows[rowIndex];
  if (row?.items.length !== 1 || (row.width === null && row.maxWidthPx === null)) return model;
  return updateRow(model, rowIndex, current => ({ ...current, width: null, maxWidthPx: null }));
}

export function setSingleWidth(model: LayoutModel, rowIndex: number, width: number): LayoutModel {
  if (model.rows[rowIndex]?.items.length !== 1 || !Number.isFinite(width)) {
    return model;
  }
  return updateRow(model, rowIndex, (row) => ({ ...row, width: clampSingleWidth(width), maxWidthPx: null }));
}

export function setAlign(model: LayoutModel, rowIndex: number, align: Align): LayoutModel {
  if (model.rows[rowIndex]?.items.length !== 1) {
    return model;
  }
  return updateRow(model, rowIndex, (row) => ({ ...row, align, offset: null }));
}

/**
 * Places a single item anywhere from 0 (left) to 1 (right). Left, center and right are stored as
 * `align`, which older versions of the plugin understand too; anything in between as `offset`.
 */
export function setPosition(model: LayoutModel, rowIndex: number, offset: number): LayoutModel {
  if (model.rows[rowIndex]?.items.length !== 1 || !Number.isFinite(offset)) {
    return model;
  }
  const value = round(Math.min(1, Math.max(0, offset)));
  const align = ALIGN_OFFSETS.find(([, at]) => at === value)?.[0];
  return updateRow(model, rowIndex, (row) => (align ? { ...row, align, offset: null } : { ...row, align: null, offset: value }));
}

/**
 * Sets the block's share of the container width. Full width is the default and is not stored; a
 * layout with text beside it stays narrow enough to leave the text room (maxBlockWidth).
 */
export function setBlockWidth(model: LayoutModel, width: number): LayoutModel {
  if (!Number.isFinite(width)) {
    return model;
  }
  const minimum = isImageFrame(model) ? MIN_SINGLE_WIDTH : MIN_BLOCK_WIDTH;
  const value = round(Math.min(maxBlockWidth(model), Math.max(minimum, width)));
  const next = { ...model, width: value >= 1 ? null : value };
  if (value >= MIN_BLOCK_WIDTH) delete next.imageFrame;
  return next;
}

/**
 * Keeps single items the size they are on screen across a change of the block's width, as the
 * frame's right edge does: the frame tightens or loosens around them instead of scaling them, which
 * is the corner's job. A stored width is a share of the item's row, so it is converted to the row's
 * new width; an item is never wider than its row, so once the frame reaches it, it narrows with the
 * frame. Items without a stored width already have a size of their own.
 *
 * The row is the block less what its frame takes from it, `inset`; `available` is the width the
 * block's own share is of. Both are in pixels: the inset does not scale with the block, so a ratio of
 * block widths alone would leave the item a little off its size.
 */
export function keepSingleSizes(before: LayoutModel, after: LayoutModel, available: number, inset = 0): LayoutModel {
  const rowWidth = (model: LayoutModel): number => (effectiveWidth(model) ?? 1) * available - inset;
  const from = rowWidth(before);
  const to = rowWidth(after);
  if (!(from > 0 && to > 0) || from === to) {
    return after;
  }
  const ratio = from / to;
  return {
    ...after,
    // Not rounded here: while the frame is dragged, the item would wobble by up to a pixel. Writing
    // the opening comment rounds it, once.
    rows: after.rows.map((row) => (row.items.length === 1 && row.width !== null ? { ...row, width: clampSingleWidth(row.width * ratio) } : row)),
  };
}

function isImageFrame(model: LayoutModel): boolean {
  return model.imageFrame === true && model.wrap === null && !hasText(model) && model.rows.length === 1
    && model.rows[0].items.length === 1 && model.rows[0].items[0].embed.kind === "image";
}

/** A saved frame share always wins, even when it is below the usual 20% minimum. */
export function initialImageFrame(model: LayoutModel): boolean {
  return model.width === null && isImageFrame(model);
}

export function hasFrameWidth(model: LayoutModel): boolean {
  return effectiveFrameWidth(model) !== null || initialImageFrame(model);
}

/** The widest a layout may be: full width, or MAX_WRAP_WIDTH with text beside it. */
export function maxBlockWidth(model: LayoutModel): number {
  return besideText(model) ? MAX_WRAP_WIDTH : 1;
}

/** The share of the container width a layout's media is drawn at; null means full width. */
export function effectiveWidth(model: LayoutModel): number | null {
  return model.width ?? (besideText(model) ? DEFAULT_WRAP_WIDTH : null);
}

/** Overall frame width, independent of the media share in a layout with text columns. */
export function effectiveFrameWidth(model: LayoutModel): number | null {
  return hasTextColumns(model) ? model.frameWidth : effectiveWidth(model);
}

export function setFrameWidth(model: LayoutModel, width: number): LayoutModel {
  if (!hasTextColumns(model)) return setBlockWidth(model, width);
  if (!Number.isFinite(width)) return model;
  const value = round(Math.min(1, Math.max(MIN_BLOCK_WIDTH, width)));
  return { ...model, frameWidth: value >= 1 ? null : value };
}

/** Whether text sits beside the layout: the note's text around its float, or its own text beside its media. */
function besideText(model: LayoutModel): boolean {
  return model.wrap !== null || hasTextColumns(model);
}

/**
 * Floats the layout to one side with the note's text wrapping around it, or stops the wrapping
 * (null). The text needs room beside the layout: a layout at full width gets DEFAULT_WRAP_WIDTH and
 * a wider one than MAX_WRAP_WIDTH is narrowed to it. Without wrapping, `skip` means nothing and goes.
 * A layout with text beside its media does not float and stays as it is.
 */
export function setWrap(model: LayoutModel, wrap: WrapSide | null): LayoutModel {
  if (hasTextColumns(model)) {
    return model;
  }
  if (wrap === null) {
    return model.wrap === null && model.skip === null ? model : { ...model, wrap: null, skip: null };
  }
  const width = Math.min(model.width ?? DEFAULT_WRAP_WIDTH, MAX_WRAP_WIDTH);
  return model.wrap === wrap && model.width === width ? model : { ...model, wrap, width };
}

/** How many lines below its place a wrapped layout starts; 0 starts it right there. */
export function setSkip(model: LayoutModel, skip: number): LayoutModel {
  if (model.wrap === null || !Number.isFinite(skip)) {
    return model;
  }
  const value = Math.min(MAX_WRAP_SKIP, Math.max(0, Math.round(skip)));
  const next = value === 0 ? null : value;
  return next === model.skip ? model : { ...model, skip: next };
}

/** Lines the text beside the media up with them: at the top (the default), in the middle or at the bottom. */
export function setValign(model: LayoutModel, valign: TextAlign): LayoutModel {
  const next = valign === "top" ? null : valign;
  return !hasTextColumns(model) || next === model.valign ? model : { ...model, valign: next };
}

/** The settings of a layout's text, as the text settings of a layout show them. */
export interface TextLayout {
  cols: number;
  gap: number | null;
  textAlign: TextJustify;
  size: number;
  /** Null follows the plugin setting; undefined leaves free positioning alone. */
  align?: Align | null;
}

/**
 * Sets how a layout's text is laid out. Columns are for a layout of text alone; where a layout sits
 * only matters when it does not float. Values out of range are brought into it; defaults are not stored.
 */
export function setTextLayout(model: LayoutModel, layout: Partial<TextLayout>): LayoutModel {
  const next = { ...model };
  if (layout.cols !== undefined && Number.isFinite(layout.cols) && isTextOnly(model)) {
    const cols = Math.min(MAX_TEXT_COLUMNS, Math.max(1, Math.round(layout.cols)));
    next.cols = cols === 1 ? null : cols;
  }
  if (layout.gap !== undefined) {
    next.gap = layout.gap === null || !Number.isFinite(layout.gap) ? null : round(Math.min(MAX_COLUMN_GAP, Math.max(0, layout.gap)));
  }
  if (next.cols === null) {
    next.gap = null;
  }
  if (layout.textAlign !== undefined) {
    next.textAlign = layout.textAlign === "left" ? null : layout.textAlign;
  }
  if (layout.size !== undefined && Number.isFinite(layout.size)) {
    const size = round(Math.min(MAX_TEXT_SIZE, Math.max(MIN_TEXT_SIZE, layout.size)));
    next.size = size === 1 ? null : size;
  }
  if (layout.align !== undefined) {
    next.align = layout.align;
    next.frameOffset = null;
  }
  return next;
}

/** The text settings of a layout, defaults filled in. */
export function textLayoutOf(model: LayoutModel): TextLayout {
  return { cols: model.cols ?? 1, gap: model.gap, textAlign: model.textAlign ?? "left", size: model.size ?? 1, align: model.frameOffset === null ? model.align : undefined };
}

/**
 * Scales every row's height by `factor`. With `singleWidths`, rows of a single item grow too, by
 * scaling their width; their height follows it. A row without a stored width uses the share it
 * currently takes up, given by `singleWidths` for that row. Multi-item rows scale from their
 * currently rendered media height when `renderedRowHeights` supplies it, else from their stored
 * height or the default row height. When the container itself scales, pass 1 for
 * `singleWidthFactor`: keep that share instead of scaling single items twice.
 */
export function scaleRows(
  model: LayoutModel,
  factor: number,
  singleWidths?: ReadonlyArray<number | null>,
  singleWidthFactor = factor,
  renderedRowHeights?: ReadonlyArray<number | null>,
): LayoutModel {
  if (!Number.isFinite(factor) || factor <= 0) {
    return model;
  }
  return {
    ...model,
    rows: model.rows.map((row, index) => {
      const items = row.items.map(item => item.embed.kind === "web" ? { ...item, height: clampHeight(webHeight(row, item) * factor) } : item);
      if (row.items.length !== 1) {
        const rendered = renderedRowHeights?.[index];
        const base = rendered != null && Number.isFinite(rendered) && rendered > 0 ? rendered : (row.height ?? DEFAULT_ROW_HEIGHT);
        return { ...row, items, height: clampHeight(base * factor) };
      }
      const current = row.width ?? singleWidths?.[index] ?? null;
      return { ...row, items, ...(singleWidths && current !== null ? { maxWidthPx: null, width: clampSingleWidth(round(current * singleWidthFactor)) } : {}) };
    }),
  };
}

/**
 * The row shares its width by the media's aspect ratios again. A row that already does comes back
 * unchanged, so nothing gets written.
 */
export function resetWeights(model: LayoutModel, rowIndex: number): LayoutModel {
  if (!model.rows[rowIndex]?.items.some((item) => item.weight !== null)) {
    return model;
  }
  return updateRow(model, rowIndex, (row) => ({ ...row, items: row.items.map((item) => ({ ...item, weight: null })) }));
}

export function setCaption(model: LayoutModel, position: ItemPosition, caption: string | null, scale?: CaptionScale | null): LayoutModel {
  const text = caption?.trim() || null;
  const item = model.rows[position.row]?.items[position.index];
  if (!item) {
    return model;
  }
  const captionScale = scale === undefined ? (text ? item.captionScale ?? null : null) : scale;
  return updateRow(model, position.row, (row) => ({
    ...row,
    items: row.items.map((current, index) => (index === position.index ? { ...current, caption: text, captionScale } : current)),
  }));
}

/** The caption an item shows: its own, or else, with `altCaptions`, the description in its embed. */
export function shownCaption(item: LayoutItem, altCaptions: boolean): string | null {
  return item.caption?.trim() ? item.caption : (altCaptions ? altCaption(item.embed) : null);
}

/** An image's or video's alt text or alias, size left out; null when it only repeats the file's name. */
export function altCaption(embed: V2Embed): string | null {
  if (embed.kind !== "image" && embed.kind !== "video") return null;
  const alt = embed.alt.trim();
  if (!alt || alt === embed.target) return null;

  const remote = isRemoteTarget(embed.target);
  const path = remote ? embed.target.split(/[?#]/, 1)[0] : embed.target;
  const name = path.slice(path.lastIndexOf("/") + 1);
  let decodedName = name;
  if (remote) {
    try {
      decodedName = decodeURIComponent(name);
    } catch {
      // An invalid escape leaves the raw name available for comparison.
    }
  }
  const fileNames = [name, decodedName];
  return alt === path || fileNames.some((fileName) => alt === fileName || alt === fileName.replace(/\.[^.]*$/, ""))
    ? null : alt;
}

export function setCaptionAlign(model: LayoutModel, rowIndex: number, captionAlign: CaptionAlign): LayoutModel {
  return updateRow(model, rowIndex, (row) => ({ ...row, captionAlign }));
}

export function setBlockCaption(model: LayoutModel, caption: CaptionSettings): LayoutModel {
  const text = caption.text.trim();
  return { ...model, caption: text ? { ...caption, text } : null };
}

/** Only the receiving row can grow. Keep wider rows intact when editing another row. */
function insertBeside(rows: LayoutRow[], index: number, at: number, item: LayoutItem, capacity: number): void {
  const row = rows[index];
  row.items.splice(at, 0, item);
  row.maxWidthPx = null;
  if (row.items.length > capacity) {
    rows.splice(index + 1, 0, { ...rowLike(row), items: row.items.splice(capacity) });
  }
}

export function rowLike(row: LayoutRow): LayoutRow {
  return { items: [], height: row.height, width: null, maxWidthPx: null, align: null, offset: null, captionAlign: row.captionAlign, extra: {} };
}

function averageWeight(row: LayoutRow): number | null {
  const weights = row.items.map((item) => item.weight).filter((weight): weight is number => weight !== null);
  return weights.length > 0 ? weights.reduce((sum, weight) => sum + weight, 0) / weights.length : null;
}

function updateRow(model: LayoutModel, rowIndex: number, update: (row: LayoutRow) => LayoutRow): LayoutModel {
  const row = model.rows[rowIndex];
  if (!row) {
    return model;
  }
  return { ...model, rows: model.rows.map((current, index) => (index === rowIndex ? update(current) : current)) };
}

function cloneRows(rows: readonly LayoutRow[]): LayoutRow[] {
  return rows.map((row) => ({ ...row, items: [...row.items] }));
}

function clampHeight(height: number): number {
  return Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, Math.round(height)));
}

function clampSingleWidth(width: number): number {
  return Math.min(1, Math.max(MIN_SINGLE_WIDTH, width));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function definedOnly(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}
