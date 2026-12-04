import test from "node:test";
import assert from "node:assert/strict";

import { MULTI_ROW_GAP, multiRowGeometry, normalizeFlexGrows, resizeProportionedPair } from "../src/layout/rowGeometry.ts";

test("default multi-item row without stored height fills any container width with equal frame heights", () => {
  const geom = multiRowGeometry([16 / 9, 1], null, null)!;
  assert.ok(geom);
  assert.equal(geom.groupMaxWidth, null);
  assert.equal(geom.frameMaxHeight, null);

  // Sum of flex grows equals item count (2), preventing Flexbox under-allocation.
  const growSum = geom.grows.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(growSum - 2) < 1e-9);

  for (const width of [248, 620, 908]) {
    const avail = width - MULTI_ROW_GAP;
    const heights = geom.grows.map((grow, i) => (avail * grow / growSum) / geom.frameRatios[i]);
    assert.ok(Math.abs(heights[0] - heights[1]) < 1e-9);
    assert.ok(Math.abs(heights[0] - geom.heightAt(width)) < 1e-9);
  }
});

test("narrow vertical screenshots normalize flex-grow sum above 1", () => {
  const geom = multiRowGeometry([0.3, 0.4], null, null)!;
  assert.ok(geom);
  const sum = geom.grows.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 2) < 1e-9);
  assert.ok(Math.abs(geom.grows[0] / geom.grows[1] - 0.3 / 0.4) < 1e-9);
  assert.deepEqual(normalizeFlexGrows([]), []);
});

test("default row with stored height tightens wide groups and shrinks narrow panes without letterboxing", () => {
  // 2:1 and 1:1 with gap 8px and stored height 220px.
  const geom = multiRowGeometry([2, 1], null, 220, 8)!;
  assert.ok(geom);
  // Wide container (908px): group tightens to 220 * 3 + 8 = 668px -> slots 440px and 220px, height 220px.
  assert.equal(geom.groupMaxWidth, 668);
  assert.equal(geom.frameMaxHeight, 220);
  assert.ok(Math.abs(geom.heightAt(908) - 220) < 1e-9);
  // Narrow container (248px): height shrinks to (248 - 8) / 3 = 80px.
  assert.ok(Math.abs(geom.heightAt(248) - 80) < 1e-9);
});

test("manual weights row shares one exact pure-CSS frame height across every column and tightens wide groups", () => {
  // Luna row 1: 16:9, 9:16, 1:1 with manual weights [1.35, 0.75, 1] and height 220px.
  const ratios = [16 / 9, 9 / 16, 1];
  const weights = [1.35, 0.75, 1];
  const geom = multiRowGeometry(ratios, weights, 220, 8)!;
  assert.ok(geom);
  assert.ok(geom.groupMaxWidth !== null);
  assert.equal(geom.frameMaxHeight, 220);

  // Every column's width / frameRatio produces the exact same shared height.
  for (const width of [250, 520, 950]) {
    const effectiveRowWidth = Math.min(width, geom.groupMaxWidth);
    const avail = effectiveRowWidth - 16;
    const growSum = geom.grows.reduce((a, b) => a + b, 0);
    const colWidths = geom.grows.map((grow) => (avail * grow) / growSum);
    const frameHeights = colWidths.map((w, i) => w / geom.frameRatios[i]);
    for (const h of frameHeights) {
      assert.ok(Math.abs(h - geom.heightAt(width)) < 1e-6);
    }
    // Preserve exact column weight ratios.
    assert.ok(Math.abs(colWidths[0] / colWidths[2] - 1.35) < 1e-9);
    assert.ok(Math.abs(colWidths[1] / colWidths[2] - 0.75) < 1e-9);
  }
  // At 950px, group tightens to ~527.5px (eliminating 99.7px horizontal blank gaps).
  assert.ok(geom.groupMaxWidth < 530 && geom.groupMaxWidth > 525);
  // At 250px, height shrinks well below 220px (eliminating vertical blank).
  assert.ok(geom.heightAt(250) < 105);
});

test("manual weights row without stored height fills container width without capping at 220px", () => {
  const geom = multiRowGeometry([16 / 9, 1], [1, 2], null, 8)!;
  assert.ok(geom);
  assert.equal(geom.groupMaxWidth, null);
  assert.equal(geom.frameMaxHeight, null);
  assert.ok(geom.heightAt(900) > 550);
});

test("invalid ratios or single-item rows return null so callers fall back cleanly", () => {
  assert.equal(multiRowGeometry([1.5], null, 220), null);
  assert.equal(multiRowGeometry([1.5, 0], null, 220), null);
  assert.equal(multiRowGeometry([1.5, Number.NaN], null, 220), null);
});

test("partial and invalid weights, zero/negative gap, and degenerate flex grows fall back deterministically", () => {
  // Partial weights treat null entries as weight 1 while still honoring manual-weight mode.
  const partial = multiRowGeometry([1, 1], [2, null], 220, 8)!;
  assert.ok(partial);
  assert.ok(Math.abs(partial.grows[0] - 4 / 3) < 1e-9);
  assert.ok(Math.abs(partial.grows[1] - 2 / 3) < 1e-9);
  assert.equal(partial.groupMaxWidth, 338); // 220 / (2/3) + 8 = 338

  // Non-positive or non-finite entries in an explicit weight list default to 1.
  const zeroWeight = multiRowGeometry([1, 1], [0, 2], 220, 8)!;
  assert.ok(zeroWeight);
  assert.ok(Math.abs(zeroWeight.grows[0] - 2 / 3) < 1e-9);
  assert.ok(Math.abs(zeroWeight.grows[1] - 4 / 3) < 1e-9);

  const negWeight = multiRowGeometry([1, 1], [-5, Number.NaN], null, 8)!;
  assert.deepEqual(negWeight.grows, [1, 1]);

  // All-null or length-mismatched weights behave like default ratio mode.
  const allNull = multiRowGeometry([2, 1], [null, null], 220, 8)!;
  const wrongLen = multiRowGeometry([2, 1], [3], 220, 8)!;
  assert.equal(allNull.groupMaxWidth, 668);
  assert.equal(wrongLen.groupMaxWidth, 668);

  // Zero gap is honored; negative or NaN gap falls back to MULTI_ROW_GAP.
  const zeroGap = multiRowGeometry([2, 1], null, 220, 0)!;
  assert.equal(zeroGap.groupMaxWidth, 660);
  assert.ok(Math.abs(zeroGap.heightAt(300) - 100) < 1e-9);
  assert.equal(multiRowGeometry([2, 1], null, 220, -4)!.groupMaxWidth, 668);
  assert.equal(multiRowGeometry([2, 1], null, 220, Number.NaN)!.groupMaxWidth, 668);

  // Non-positive or non-finite storedHeight disables height capping.
  assert.equal(multiRowGeometry([2, 1], null, 0)!.groupMaxWidth, null);
  assert.equal(multiRowGeometry([2, 1], null, -100)!.frameMaxHeight, null);

  // normalizeFlexGrows replaces 0, NaN, negative and infinite inputs with 1 and keeps sum = count.
  const mixed = normalizeFlexGrows([0, 2]);
  assert.ok(Math.abs(mixed[0] - 2 / 3) < 1e-9);
  assert.ok(Math.abs(mixed[1] - 4 / 3) < 1e-9);
  assert.deepEqual(normalizeFlexGrows([0, Number.NaN, -3, Number.POSITIVE_INFINITY]), [1, 1, 1, 1]);
});

test("the divider keeps its starting position when a column is already narrower than the minimum", () => {
  assert.deepEqual(resizeProportionedPair([40, 200], 0, -3, 60, [1, 1], 200, 592), [40, 200]);
  assert.deepEqual(resizeProportionedPair([40, 200], 0, 3, 60, [1, 1], 200, 592), [43, 197]);
  assert.deepEqual(resizeProportionedPair([200, 40], 0, 3, 60, [1, 1], null, 240), [200, 40]);
});

test("resizeProportionedPair keeps wide-tightened and 3-column rows above MIN_COLUMN_WIDTH", () => {
  const renderedWidths = (ratios: number[], widths: number[], storedHeight: number, containerWidth: number): number[] => {
    const geom = multiRowGeometry(ratios, widths, storedHeight, MULTI_ROW_GAP)!;
    const totalGap = (ratios.length - 1) * MULTI_ROW_GAP;
    const avail = Math.min(containerWidth, geom.groupMaxWidth ?? containerWidth) - totalGap;
    const growSum = geom.grows.reduce((a, b) => a + b, 0);
    return geom.grows.map((grow) => (avail * grow) / growSum);
  };

  // Two 1:1 images at height 220 in a wide pane: moderate drag stays smooth; extreme drag stops at 60px.
  const smooth = resizeProportionedPair([220, 220], 0, 40, 60, [1, 1], 220, 892);
  assert.deepEqual(smooth, [260, 180]);

  const clamped220 = resizeProportionedPair([220, 220], 0, 160, 60, [1, 1], 220, 892);
  const rendered220 = renderedWidths([1, 1], clamped220, 220, 900);
  assert.ok(Math.abs(rendered220[0] - 220) < 0.05);
  assert.ok(rendered220[1] >= 59.95 && rendered220[1] <= 60.05);

  // High storedHeight (600px) also stays at 60px instead of collapsing to ~31.6px.
  const clamped600 = resizeProportionedPair([600, 600], 0, 540, 60, [1, 1], 600, 1500);
  const rendered600 = renderedWidths([1, 1], clamped600, 600, 1508);
  assert.ok(Math.abs(rendered600[0] - 600) < 0.05);
  assert.ok(rendered600[1] >= 59.95 && rendered600[1] <= 60.05);

  // Three-column row where column 2 is already narrow (80px): dragging pair (0, 1) must not crush column 2 below 60px.
  const clamped3 = resizeProportionedPair([220, 220, 80], 0, 180, 60, [1, 1, 80 / 220], 220, 900);
  const rendered3 = renderedWidths([1, 1, 80 / 220], clamped3, 220, 916);
  for (const w of rendered3) {
    assert.ok(w >= 59.95, `expected every column >= 60px, got ${rendered3.join(", ")}`);
  }

  // Intermediate pane (starts untightened at 360px, tightens mid-drag): stops at rendered 60px floor.
  const intermediate = resizeProportionedPair([180, 180], 0, 140, 60, [1, 1], 220, 360);
  const renderedMid = renderedWidths([1, 1], intermediate, 220, 368);
  assert.ok(renderedMid[1] >= 59.95);

  // Narrow untightened pane matches standard 60px pair floor.
  assert.deepEqual(resizeProportionedPair([120, 120], 0, 100, 60, [1, 1], 220, 240), [180, 60]);

  // Tiny tightened group ([0.5, 0.5] at height 80 -> 40px each) stays at achievable floor without collapsing or inverting.
  assert.deepEqual(resizeProportionedPair([40, 40], 0, 30, 60, [0.5, 0.5], 80, 800), [40, 40]);

  // Asymmetric row where column 1 naturally caps at 44px does not jump backward on rightward drag.
  const asymRight = resizeProportionedPair([220, 44], 0, 20, 60, [1, 0.2], 220, 892);
  assert.ok(Math.abs(asymRight[0] - 220) < 1e-9);
  const asymLeft = resizeProportionedPair([220, 44], 0, -200, 60, [1, 0.2], 220, 892);
  const renderedAsym = renderedWidths([1, 0.2], asymLeft, 220, 900);
  assert.ok(renderedAsym[0] >= 59.95 && renderedAsym[1] >= 43.95);

  // Uncapped row and invalid inputs behave safely.
  assert.deepEqual(resizeProportionedPair([200, 200], 0, 180, 60, [1, 1], null, 400), [340, 60]);
  assert.deepEqual(resizeProportionedPair([200, 200], 0, Number.NaN, 60, [1, 1], 220, 800), [200, 200]);
});
