import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CSS_PX_PER_MM,
  DEFAULT_CUSTOM_WIDTH_PX,
  DEFAULT_DOWNSCALE_PERCENT,
  DEFAULT_PAPER_PREVIEW_CONFIG,
  MARGIN_PRESETS_MM,
  MAX_CUSTOM_WIDTH_PX,
  MIN_CUSTOM_WIDTH_PX,
  PAPER_PRESETS,
  clampCustomWidthPx,
  clampDownscalePercent,
  computeFitScale,
  computePageGuideOffsets,
  computePaperGeometry,
} from "../src/export/paperPresets.ts";

function approxEqual(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `Expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

test("A4 portrait and landscape geometry match exact CSS px formula across margin presets", () => {
  const a4PortraitDefault = computePaperGeometry(DEFAULT_PAPER_PREVIEW_CONFIG);
  assert.equal(a4PortraitDefault.paperWidthMm, 210);
  assert.equal(a4PortraitDefault.paperHeightMm, 297);
  assert.equal(a4PortraitDefault.marginMm, 10);
  assert.equal(a4PortraitDefault.downscalePercent, 100);
  approxEqual(a4PortraitDefault.printableWidthPx, (210 - 20) * CSS_PX_PER_MM);
  approxEqual(a4PortraitDefault.printableHeightPx, (297 - 20) * CSS_PX_PER_MM);

  const a4LandscapeDefault = computePaperGeometry({
    ...DEFAULT_PAPER_PREVIEW_CONFIG,
    orientation: "landscape",
  });
  assert.equal(a4LandscapeDefault.paperWidthMm, 297);
  assert.equal(a4LandscapeDefault.paperHeightMm, 210);
  approxEqual(a4LandscapeDefault.printableWidthPx, a4PortraitDefault.printableHeightPx);
  approxEqual(a4LandscapeDefault.printableHeightPx, a4PortraitDefault.printableWidthPx);

  for (const [margin, marginMm] of Object.entries(MARGIN_PRESETS_MM) as Array<[keyof typeof MARGIN_PRESETS_MM, number]>) {
    const geo = computePaperGeometry({
      ...DEFAULT_PAPER_PREVIEW_CONFIG,
      margin,
    });
    assert.equal(geo.marginMm, marginMm);
    approxEqual(geo.printableWidthPx, (210 - 2 * marginMm) * CSS_PX_PER_MM);
    approxEqual(geo.printableHeightPx, (297 - 2 * marginMm) * CSS_PX_PER_MM);
  }
});

test("Letter geometry produces exact 96 DPI CSS dimensions", () => {
  const letterNone = computePaperGeometry({
    paper: "letter",
    orientation: "portrait",
    margin: "none",
    downscalePercent: 100,
    customWidthPx: 700,
  });
  // 215.9mm = 8.5in = 816px; 279.4mm = 11in = 1056px.
  approxEqual(letterNone.printableWidthPx, 816);
  approxEqual(letterNone.printableHeightPx, 1056);

  const letterLandscapeWide = computePaperGeometry({
    paper: "letter",
    orientation: "landscape",
    margin: "wide",
    downscalePercent: 100,
    customWidthPx: 700,
  });
  approxEqual(letterLandscapeWide.printableWidthPx, (279.4 - 50) * CSS_PX_PER_MM);
  approxEqual(letterLandscapeWide.printableHeightPx, (215.9 - 50) * CSS_PX_PER_MM);
});

test("downscalePercent widens CSS layout area inversely and clamps to 50..100", () => {
  const base = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 100,
    customWidthPx: 700,
  });
  const scaled80 = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 80,
    customWidthPx: 700,
  });
  approxEqual(scaled80.printableWidthPx, base.printableWidthPx / 0.8);
  approxEqual(scaled80.printableHeightPx, base.printableHeightPx / 0.8);

  const tooLow = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 10,
    customWidthPx: 700,
  });
  assert.equal(tooLow.downscalePercent, 50);
  approxEqual(tooLow.printableWidthPx, base.printableWidthPx / 0.5);

  const tooHigh = computePaperGeometry({
    paper: "a4",
    orientation: "portrait",
    margin: "default",
    downscalePercent: 150,
    customWidthPx: 700,
  });
  assert.equal(tooHigh.downscalePercent, 100);
  approxEqual(tooHigh.printableWidthPx, base.printableWidthPx);

  assert.equal(clampDownscalePercent(Number.NaN), DEFAULT_DOWNSCALE_PERCENT);
  assert.equal(clampDownscalePercent(Number.POSITIVE_INFINITY), DEFAULT_DOWNSCALE_PERCENT);
});

test("custom paper clamps printable width to 320..1400 and preserves standard aspect height", () => {
  assert.equal(clampCustomWidthPx(120), MIN_CUSTOM_WIDTH_PX);
  assert.equal(clampCustomWidthPx(2400), MAX_CUSTOM_WIDTH_PX);
  assert.equal(clampCustomWidthPx(640), 640);
  assert.equal(clampCustomWidthPx(Number.NaN), DEFAULT_CUSTOM_WIDTH_PX);

  const customPortrait = computePaperGeometry({
    paper: "custom",
    orientation: "portrait",
    margin: "wide",
    downscalePercent: 75,
    customWidthPx: 640,
  });
  assert.equal(customPortrait.paperWidthMm, null);
  assert.equal(customPortrait.paperHeightMm, null);
  assert.equal(customPortrait.printableWidthPx, 640);
  approxEqual(customPortrait.printableHeightPx, 640 * (PAPER_PRESETS.a4.heightMm / PAPER_PRESETS.a4.widthMm));

  const customLandscape = computePaperGeometry({
    paper: "custom",
    orientation: "landscape",
    margin: "default",
    downscalePercent: 100,
    customWidthPx: 100,
  });
  assert.equal(customLandscape.printableWidthPx, MIN_CUSTOM_WIDTH_PX);
  approxEqual(customLandscape.printableHeightPx, MIN_CUSTOM_WIDTH_PX * (PAPER_PRESETS.a4.widthMm / PAPER_PRESETS.a4.heightMm));
});

test("computeFitScale scales down only when stage is narrower and never upscales", () => {
  assert.equal(computeFitScale(1000, 718), 1);
  assert.equal(computeFitScale(718, 718), 1);
  approxEqual(computeFitScale(359, 718), 0.5);
  assert.equal(computeFitScale(0, 718), 1);
  assert.equal(computeFitScale(-50, 718), 1);
  assert.equal(computeFitScale(500, 0), 1);
  assert.equal(computeFitScale(Number.NaN, 718), 1);
});

test("computePageGuideOffsets returns simulated page boundaries strictly inside content height", () => {
  assert.deepEqual(computePageGuideOffsets(0, 1000), []);
  assert.deepEqual(computePageGuideOffsets(999, 1000), []);
  assert.deepEqual(computePageGuideOffsets(1000, 1000), []);
  assert.deepEqual(computePageGuideOffsets(1000.5, 1000), []);
  assert.deepEqual(computePageGuideOffsets(1002, 1000), [1000]);
  assert.deepEqual(computePageGuideOffsets(3400, 1000), [1000, 2000, 3000]);
  assert.deepEqual(computePageGuideOffsets(5000, 1000, 2), [1000, 2000]);
  assert.deepEqual(computePageGuideOffsets(2500, 0), []);
  assert.deepEqual(computePageGuideOffsets(Number.NaN, 1000), []);
});
