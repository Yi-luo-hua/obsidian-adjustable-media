/** Gap in CSS pixels between adjacent items in a multi-item row (matches `.vml-row` in styles.css). */
export const MULTI_ROW_GAP = 8;

export interface MultiRowGeometry {
  /** Normalized flex-grow per item (average 1, sum = item count >= 2). */
  grows: number[];
  /** Aspect ratio (width / height) of each item's media frame so every frame shares one exact height. */
  frameRatios: number[];
  /** Row max-inline-size in px when storedHeight caps the row; null fills the available container width. */
  groupMaxWidth: number | null;
  /** Media frame max-block-size in px when storedHeight caps the row; null fills by container width. */
  frameMaxHeight: number | null;
  /** Exact shared media-frame height in px at a given container width. */
  heightAt(containerWidth: number): number;
}

/**
 * Normalizes positive flex weights so they average 1 (sum = count).
 * Avoids Flexbox under-allocating free space when raw ratios sum below 1 (e.g. two narrow screenshots).
 */
export function normalizeFlexGrows(values: readonly number[]): number[] {
  const count = values.length;
  if (count === 0) {
    return [];
  }
  const positive = values.map((value) => (Number.isFinite(value) && value > 0 ? value : 1));
  const sum = positive.reduce((total, value) => total + value, 0);
  if (!(sum > 0)) {
    return positive.map(() => 1);
  }
  return positive.map((value) => (count * value) / sum);
}

/**
 * Unified multi-row geometry shared by live preview, reading view and static export.
 *
 * - Default rows (`storedHeight === null`, no manual weights): fill the available width with equal-height
 *   frames (`aspect-ratio: r_i`) and zero letterboxing.
 * - Rows with `storedHeight`: cap both height and total group width (`H_s * R + G` or `H_s / k + G`) so
 *   narrow containers shrink proportionally (no vertical blank) and wide containers tighten the group
 *   (visual gap stays equal to `gap`, no horizontal blank).
 * - Manual `widths` rows: normalize shares `p_i` and set each frame's ratio to `p_i / k` where
 *   `k = max_i(p_i / r_i)`, yielding one identical frame height across columns with pure CSS.
 */
export function multiRowGeometry(
  ratios: readonly number[],
  weights: readonly (number | null)[] | null,
  storedHeight: number | null,
  gap = MULTI_ROW_GAP,
): MultiRowGeometry | null {
  const count = ratios.length;
  if (count < 2 || !ratios.every((ratio) => Number.isFinite(ratio) && ratio > 0)) {
    return null;
  }
  const validGap = Number.isFinite(gap) && gap >= 0 ? gap : MULTI_ROW_GAP;
  const totalGap = (count - 1) * validGap;
  const capHeight = storedHeight !== null && Number.isFinite(storedHeight) && storedHeight > 0 ? storedHeight : null;

  const hasWeights = weights !== null && weights.length === count && weights.some((weight) => weight !== null);
  if (!hasWeights) {
    const ratioSum = ratios.reduce((sum, ratio) => sum + ratio, 0);
    const grows = normalizeFlexGrows(ratios);
    const frameRatios = [...ratios];
    const groupMaxWidth = capHeight !== null ? roundPx(capHeight * ratioSum + totalGap) : null;
    return {
      grows,
      frameRatios,
      groupMaxWidth,
      frameMaxHeight: capHeight,
      heightAt(containerWidth: number): number {
        const available = Math.max(0, containerWidth - totalGap);
        const natural = available / ratioSum;
        return capHeight !== null ? Math.min(capHeight, natural) : natural;
      },
    };
  }

  const rawWeights = weights.map((weight) => (weight !== null && Number.isFinite(weight) && weight > 0 ? weight : 1));
  const weightSum = rawWeights.reduce((sum, weight) => sum + weight, 0);
  const shares = rawWeights.map((weight) => weight / weightSum);
  const maxInvRatio = Math.max(...shares.map((share, index) => share / ratios[index]));
  const grows = shares.map((share) => count * share);
  const frameRatios = shares.map((share) => share / maxInvRatio);
  const groupMaxWidth = capHeight !== null ? roundPx(capHeight / maxInvRatio + totalGap) : null;
  return {
    grows,
    frameRatios,
    groupMaxWidth,
    frameMaxHeight: capHeight,
    heightAt(containerWidth: number): number {
      const available = Math.max(0, containerWidth - totalGap);
      const natural = available * maxInvRatio;
      return capHeight !== null ? Math.min(capHeight, natural) : natural;
    },
  };
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Moves the boundary between column `index` and `index + 1` on a proportioned row, keeping every
 * rendered column at least `minColumnWidth` wide even when `storedHeight` tightens the row group.
 * When the tightened group or an item's natural cap (`storedHeight * ratio`) is narrower than
 * `minColumnWidth`, each column's floor scales down to what is achievable so drag stays smooth.
 */
export function resizeProportionedPair(
  startWidths: readonly number[],
  index: number,
  delta: number,
  minColumnWidth: number,
  ratios: readonly number[],
  storedHeight: number | null,
  availableWidth = Number.POSITIVE_INFINITY,
): number[] {
  const count = startWidths.length;
  const left = startWidths[index];
  const right = startWidths[index + 1];
  if (
    count < 2
    || left === undefined
    || right === undefined
    || !Number.isFinite(delta)
    || ratios.length !== count
    || !startWidths.every((width) => Number.isFinite(width) && width > 0)
    || !ratios.every((ratio) => Number.isFinite(ratio) && ratio > 0)
  ) {
    return [...startWidths];
  }

  const total = left + right;
  const sum = startWidths.reduce((acc, width) => acc + width, 0);
  const avail = Number.isFinite(availableWidth) ? Math.max(sum, availableWidth) : Number.POSITIVE_INFINITY;
  const minCol = Number.isFinite(minColumnWidth) && minColumnWidth > 0 ? minColumnWidth : 0;

  if (storedHeight === null || !Number.isFinite(storedHeight) || storedHeight <= 0) {
    const leftFloor = Math.min(minCol, total / 2, left);
    const rightFloor = Math.min(minCol, total / 2, right);
    const nextLeft = Math.min(total - rightFloor, Math.max(leftFloor, left + delta));
    const result = [...startWidths];
    result[index] = nextLeft;
    result[index + 1] = total - nextLeft;
    return result;
  }

  let startMaxInv = 0;
  let otherMaxInv = 0;
  for (let i = 0; i < count; i += 1) {
    const inv = startWidths[i] / ratios[i];
    if (inv > startMaxInv) startMaxInv = inv;
    if (i !== index && i !== index + 1 && inv > otherMaxInv) otherMaxInv = inv;
  }

  const contScale = Number.isFinite(avail) ? avail / sum : Number.POSITIVE_INFINITY;
  const startScale = Math.min(contScale, storedHeight / startMaxInv);
  const pairCap = Math.min(
    minCol,
    Number.isFinite(contScale) ? (total * contScale) / 2 : Number.POSITIVE_INFINITY,
    otherMaxInv > 0 ? (storedHeight * total) / (2 * otherMaxInv) : Number.POSITIVE_INFINITY,
  );
  const leftFloor = Math.min(pairCap, storedHeight * ratios[index], left * startScale);
  const rightFloor = Math.min(pairCap, storedHeight * ratios[index + 1], right * startScale);

  let otherBound = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    if (i === index || i === index + 1) continue;
    const floor = Math.min(minCol, startWidths[i] * startScale);
    if (floor > 0) {
      otherBound = Math.min(otherBound, (storedHeight * startWidths[i]) / floor);
    }
  }

  const leftRatio = ratios[index];
  const rightRatio = ratios[index + 1];
  const invContScale = Number.isFinite(contScale) ? sum / avail : 0;

  let lo = Math.max(
    leftFloor * invContScale,
    leftFloor > 0 ? (total * leftFloor) / (storedHeight * rightRatio + leftFloor) : 0,
    (leftFloor * otherMaxInv) / storedHeight,
    Number.isFinite(otherBound) ? total - rightRatio * otherBound : 0,
  );
  let hi = Math.min(
    total - rightFloor * invContScale,
    rightFloor > 0 ? (total * storedHeight * leftRatio) / (storedHeight * leftRatio + rightFloor) : total,
    total - (rightFloor * otherMaxInv) / storedHeight,
    Number.isFinite(otherBound) ? leftRatio * otherBound : total,
  );

  // Floating-point guard when lo and hi coincide on an immobilized tiny pair.
  if (lo > hi) {
    const mid = (lo + hi) / 2;
    lo = mid;
    hi = mid;
  }

  const nextLeft = Math.min(hi, Math.max(lo, left + delta));
  const result = [...startWidths];
  result[index] = nextLeft;
  result[index + 1] = total - nextLeft;
  return result;
}
