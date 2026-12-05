import assert from "node:assert/strict";
import { test } from "node:test";
import { readingViewHarness } from "./support/readingViewHarness.ts";

const media = '<!-- vml -->\n![[old.png]]\n<!-- /vml -->\n\nBody';

const web = '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->\n<iframe src="https://example.org"></iframe>\n<!-- /vml -->\n\nBody';

test("a hidden retained web section finishes its pending layout before returning to reading", async () => {
  const host = await readingViewHarness(web, false);
  host.section(web, 0, 4);
  host.setMode("source");
  await host.finishWebRender();
  assert.deepEqual(host.renders, ['<iframe src="https://example.org"></iframe>']);
  host.setMode("preview"); host.frame();
  assert.equal(host.rerenders, 0);
  assert.equal(host.renders.length, 1);
  host.dispose();
});

for (const stale of ["buffer", "snapshot", "file", "section", "plugin"]) {
  test(`a hidden web completion rejects a stale ${stale}`, async () => {
    const host = await readingViewHarness(web, false), section = host.section(web, 0, 4);
    host.setMode("source");
    if (stale === "buffer" || stale === "snapshot") host.setHost(web + " changed");
    if (stale === "snapshot") { host.setMode("preview"); host.edit(web + " changed"); host.setMode("source"); }
    if (stale === "file") host.openFile("Other note");
    if (stale === "section") section.dispose();
    if (stale === "plugin") host.dispose();
    await host.finishWebRender();
    assert.deepEqual(host.renders, []);
    if (stale !== "plugin") host.dispose();
  });
}

test("an expired hidden web render retries even when only unrelated body text changed", async () => {
  const host = await readingViewHarness(web, false), section = host.section(web, 0, 4);
  host.setMode("source");
  const next = web + "\n\nUnrelated paragraph";
  host.setHost(next);
  await host.finishWebRender();
  assert.deepEqual(host.renders, []);
  host.setMode("preview"); host.frame();
  assert.equal(host.rerenders, 1);
  section.reprocess(next);
  await host.finishWebRender(); host.frame();
  assert.deepEqual(host.renders, ['<iframe src="https://example.org"></iframe>']);
  host.dispose();
});

test("reprocessing and unloading a section release the previous float before installing its replacement", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"wrap":"right"} -->');
  const host = await readingViewHarness(text, false), section = host.section(text);
  assert.equal(host.counts.activeWraps, 1);
  for (let n = 0; n < 5; n++) { section.reprocess(text); assert.equal(host.counts.activeWraps, 1); }
  host.dispose();
  assert.equal(host.counts.activeWraps, 0);
});

test("resuming a hidden reader reconciles edits instead of reusing an older layout snapshot", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"wrap":"right"} -->');
  const host = await readingViewHarness(text, false), section = host.section(text);
  host.frame(); host.setMode("source");
  const next = text.replace('"right"', '"left"');
  host.setHost(next); host.setMode("preview");
  assert.equal(host.rerenders, 1);
  section.reprocess(next); host.frame();
  assert.equal(host.counts.activeWraps, 1);
  host.dispose();
  assert.equal(host.counts.activeWraps, 0);
});

test("unchanged reading DOM and its projection survive mode round trips without a blank full rerender", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media); host.section(media, 4); host.frame();
  const projection = host.projection;
  for (let n = 0; n < 4; n++) { host.setMode("source"); host.setMode("preview"); host.frame(); }
  assert.equal(host.projection, projection);
  assert.equal(host.rerenders, 0);
  assert.equal(host.renders.length, 1);
  host.dispose();
});

test("deleting the last layout holds the editor until reading parses the new plain text", async () => {
  const plain = "Body";
  const host = await readingViewHarness(media, false);
  const oldImage = host.section(media), oldBody = host.section(media, 4);
  host.frame(); host.setMode("source");
  host.editInPane(plain);
  assert.equal(host.readingHeld, true);
  host.setMode("preview"); host.frame();
  assert.equal(host.readingHeld, true);
  host.setMode("source"); host.tick();
  assert.equal(host.readingHeld, true, "returning to the editor cancels the reveal timeout");
  host.setMode("preview"); host.frame();
  oldImage.dispose(); oldBody.dispose();
  host.setSectionSource(plain);
  host.section(plain, 0); host.frame();
  assert.equal(host.readingHeld, false);
  host.dispose();
});

test("adding the first layout reprocesses reused plain sections and reveals before timeout", async () => {
  const plain = "Body";
  const host = await readingViewHarness(plain, false);
  const body = host.section(plain, 0);
  host.setMode("source"); host.editInPane(media);
  host.section(media); host.setSectionSource(media);
  host.setMode("preview"); host.frame();
  assert.equal(host.rerenders, 1);
  assert.equal(host.readingHeld, true);
  body.move(4); body.reprocess(media);
  host.frame();
  assert.equal(host.rerenders, 1);
  assert.equal(host.readingHeld, false);
  host.dispose();
});

test("undoing the edit reuses the exact retained reading DOM without a hold or rerender", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media); host.section(media, 4); host.frame();
  host.setMode("source"); host.editInPane(media + " changed");
  assert.equal(host.readingHeld, true);
  host.editInPane(media);
  assert.equal(host.readingHeld, false);
  host.setMode("preview"); host.frame();
  assert.equal(host.rerenders, 0);
  assert.equal(host.renders.length, 1);
  host.dispose();
});

test("retained paragraph sections refresh authored blank spacing without reinstalling layouts", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const body = host.section(media, 4);
  host.frame();
  const spaced = media + "\n\n\n\nNext";
  host.setHost(spaced); host.edit(spaced); host.frame();
  assert.equal(body.spaced, true);
  assert.equal(body.cssProps["--vml-extra-blank-lines"], "2");
  assert.equal(host.counts.remeasurements, 1);
  host.setHost(media); host.edit(media); host.frame();
  assert.equal(body.spaced, false);
  assert.equal(host.counts.remeasurements, 2);
  assert.equal(host.rerenders, 0);
  host.dispose();
});

test("a float's closing section applies spacing for the current source boundary", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"wrap":"right"} -->');
  const host = await readingViewHarness(text, false);
  host.section(text, 1);
  const closing = host.section(text, 2);
  host.frame();
  assert.equal(closing.classes.has("vml-rv-float-blank"), true);
  const tight = text.replace("\n\nBody", "\nBody");
  host.setHost(tight); host.edit(tight); host.frame();
  closing.reprocess(tight); host.frame();
  assert.equal(closing.classes.has("vml-rv-float-blank"), false);
  assert.equal(closing.classes.has("vml-rv-first-float-tight"), true);
  assert.equal(host.renders.length, 1);
  host.dispose();
});

test("native HTML sections that include a V3 closer are hidden after the opening layout renders", async () => {
  const text = '<!-- vml {"v":3,"kind":"media","rows":[{"items":1}]} -->\n<iframe src="https://example.org"></iframe>\n<!-- /vml -->\n\nBody';
  const host = await readingViewHarness(text);
  host.section(text, 0, 0);
  const body = host.section(text, 1, 2);
  assert.equal(host.renders.length, 1);
  assert.equal(body.empties, 1);
  host.dispose();
});

test("file-open retires the previous reader before establishing the newly loaded file", async () => {
  const host = await readingViewHarness(media);
  host.section(media); host.frame();
  const previous = host.projection;
  const next = media.replace("old.png", "new.png");
  const count = host.rerenders;
  host.openFile(next);
  assert.notEqual(host.projection, previous);
  assert.equal(host.rerenders, count + 1);
  host.section(next); host.frame();
  assert.equal(host.renders.at(-1), "![[new.png]]");
  assert.equal(host.projection!.phase, "settled");
  host.dispose();
});

test("a new reader adopts its first matching section after the host finishes loading", async () => {
  const next = media.replace("old.png", "new.png");
  const host = await readingViewHarness(media, true, next);
  host.setHost(next);
  host.section(next);
  host.frame();
  assert.deepEqual(host.renders, ["![[new.png]]"]);
  assert.equal(host.projection!.phase, "settled");
  host.dispose();
});

test("the previous loading buffer cannot replace the opened file's exact disk source", async () => {
  const next = media.replace("old.png", "loaded.png");
  const host = await readingViewHarness(media, true, next);
  host.section(media); host.frame();
  assert.deepEqual(host.renders, []);
  host.setHost(next); host.section(next); host.frame();
  assert.equal(host.renders.at(-1), "![[loaded.png]]");
  assert.equal(host.projection!.phase, "settled");
  host.dispose();
});

test("initial host confirmation cannot replace an explicit desired edit", async () => {
  const host = await readingViewHarness(media);
  const next = media.replace("old.png", "desired.png");
  host.edit(next);
  const section = host.section(media);
  host.frame();
  assert.deepEqual(host.renders, []);
  host.setHost(next);
  section.reprocess(next);
  host.tick(); host.frame();
  assert.deepEqual(host.renders, ["![[desired.png]]"]);
  host.dispose();
});

test("retained media sections settle after unrelated body edits without full rerenders", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const body = host.section(media, 4);
  host.frame();
  assert.equal(host.projection!.phase, "settled");
  for (const text of [media + " more", media + " more text", media]) {
    host.setHost(text); host.edit(text); body.reprocess(text); host.frame();
    assert.equal(host.projection!.phase, "settled");
    assert.deepEqual(host.projection!.coverage, host.projection!.required);
    assert.deepEqual(host.projection!.measuredCoverage, host.projection!.required);
  }
  assert.equal(host.renders.length, 1);
  assert.equal(host.rerenders, 0);
  host.dispose();
});

test("retained duplicate sections use their host positions after an insertion above them", async () => {
  const text = media + "\n\n" + media;
  const host = await readingViewHarness(text, false);
  const sections = [1, 4, 7, 10].map(line => host.section(text, line));
  host.frame();
  const next = "# Intro\n\n" + text;
  host.setHost(next); host.edit(next);
  sections.forEach((section, index) => section.move([3, 6, 9, 12][index]));
  host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.equal(host.projection!.coverage[0].from, next.indexOf("![[old.png]]"));
  assert.equal(host.projection!.coverage[2].from, next.lastIndexOf("![[old.png]]"));
  assert.deepEqual(host.projection!.coverage, host.projection!.required);
  assert.equal(host.renders.length, 2);
  assert.equal(host.rerenders, 0);
  host.dispose();
});

test("retained EOF sections can gain a following paragraph without changing their source", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media, 4); host.frame();
  const next = media + "\n\nNew paragraph";
  host.setHost(next); host.edit(next); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.deepEqual(host.projection!.required, [{ from: media.indexOf("Body"), to: media.length + 1 }]);
  host.dispose();
});

test("retained sections cannot confirm a desired snapshot before their host adopts it", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media); host.frame();
  const next = media + " more";
  host.edit(next); host.frame();
  assert.equal(host.projection!.phase, "waitingForHost");
  assert.deepEqual(host.projection!.coverage, []);
  host.setHost(next); host.tick(); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.equal(host.renders.length, 1);
  host.dispose();
});

test("changed media source is not counted until the host section is reprocessed", async () => {
  const host = await readingViewHarness(media, false);
  const section = host.section(media); host.frame();
  const next = media.replace("old.png", "new.png");
  host.setHost(next); host.edit(next); host.frame();
  assert.equal(host.projection!.phase, "projecting");
  assert.deepEqual(host.projection!.coverage, []);
  section.reprocess(next); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.deepEqual(host.renders, ["![[old.png]]", "![[new.png]]"]);
  assert.equal(host.rerenders, 0);
  host.dispose();
});

test("unchanged media lines with changed layout settings must be installed again", async () => {
  const host = await readingViewHarness(media, false);
  const section = host.section(media); host.frame();
  const next = media.replace("<!-- vml -->", '<!-- vml {"v":2,"width":0.6} -->');
  host.setHost(next); host.edit(next); host.frame();
  assert.equal(host.projection!.phase, "projecting");
  assert.deepEqual(host.projection!.coverage, []);
  section.reprocess(next); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.equal(host.rerenders, 1);
  host.dispose();
});

test("wrap body dependencies prevent stale floats from being counted as installed", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"v":2,"wrap":"right"} -->');
  const host = await readingViewHarness(text, false);
  const section = host.section(text); host.frame();
  const next = text + " more";
  host.setHost(next); host.edit(next); host.frame();
  assert.equal(host.projection!.phase, "projecting");
  assert.deepEqual(host.projection!.coverage, []);
  section.reprocess(next); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.equal(host.rerenders, 1);
  host.dispose();
});

test("missing host section info stays pending and retagging preserves section cleanup", async () => {
  const host = await readingViewHarness(media, false);
  const section = host.section(media); host.frame();
  section.setInfoAvailable(false);
  const next = media + " more";
  host.setHost(next); host.edit(next); host.frame();
  assert.equal(host.projection!.phase, "projecting");
  assert.deepEqual(host.projection!.coverage, []);
  section.setInfoAvailable(true); host.scroll(); host.frame();
  assert.equal(host.projection!.phase, "settled");
  section.dispose(); host.scroll(); host.frame();
  assert.deepEqual(host.projection!.required, []);
  host.dispose();
});

test("deleting an earlier media row reinstalls a retained section with its new row settings", async () => {
  const text = '<!-- vml {"v":2,"rows":[{"height":100},{"height":300}]} -->\n![[first.png]]\n\n![[second.png]]\n<!-- /vml -->\n\nBody';
  const host = await readingViewHarness(text, false);
  const section = host.section(text, 3); host.frame();
  assert.deepEqual(host.renderedRows, [[300]]);
  const next = text.replace("![[first.png]]\n\n", "");
  host.setHost(next); host.edit(next); section.move(1); host.frame();
  assert.equal(host.projection!.phase, "projecting");
  assert.deepEqual(host.projection!.coverage, []);
  assert.equal(host.rerenders, 1);
  host.scroll(); host.frame();
  assert.equal(host.rerenders, 1);
  section.reprocess(next); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.deepEqual(host.renderedRows, [[300], [100]]);
  host.dispose();
});

test("moving retained media into a different block reinstalls that block's settings", async () => {
  const first = '<!-- vml {"v":2,"rows":[{"height":100}]} -->\n![[first.png]]\n<!-- /vml -->';
  const second = '<!-- vml {"v":2,"rows":[{"height":300}]} -->\n![[second.png]]\n<!-- /vml -->';
  const text = first + "\n\n" + second;
  const host = await readingViewHarness(text, false);
  const section = host.section(text, 5); host.frame();
  assert.deepEqual(host.renderedRows, [[300]]);
  const next = text.replace("first.png", "temp.png").replace("second.png", "first.png").replace("temp.png", "second.png");
  host.setHost(next); host.edit(next); section.move(1); host.frame();
  assert.equal(host.projection!.phase, "projecting");
  assert.equal(host.rerenders, 1);
  section.reprocess(next); host.frame();
  assert.equal(host.projection!.phase, "settled");
  assert.deepEqual(host.renderedRows, [[300], [100]]);
  host.dispose();
});

for (const kind of ["markdown", "canvas"] as const) {
  test(`${kind} preview refreshes installed captions when the setting changes with the same source`, async () => {
    const text = '<!-- vml -->\n![[image.png|A caption]]\n<!-- /vml -->';
    const host = await readingViewHarness(text, false, text, kind);
    const section = host.section(text);
    host.frame();
    assert.deepEqual(host.renderedCaptions, [[null]]);

    host.setAltCaptions(true);
    assert.equal(host.rerenders, 1);
    section.reprocess(text);
    host.frame();
    assert.deepEqual(host.renderedCaptions, [[null], ["A caption"]]);

    host.setAltCaptions(false);
    assert.equal(host.rerenders, 2);
    section.reprocess(text);
    host.frame();
    assert.deepEqual(host.renderedCaptions, [[null], ["A caption"], [null]]);
    host.dispose();
  });
}

for (const event of ["layoutChanged", "mutate"] as const) {
  test(`Canvas ${event} reinstalls a retained media section with its new row settings`, async () => {
    const text = '<!-- vml {"v":2,"rows":[{"height":100},{"height":300}]} -->\n![[first.png]]\n\n![[second.png]]\n<!-- /vml -->';
    const host = await readingViewHarness(text, false, text, "canvas");
    const section = host.section(text, 3); host.frame();
    assert.deepEqual(host.renderedRows, [[300]]);
    const next = text.replace("![[first.png]]\n\n", "");
    host.setHost(next); section.move(1); host[event](); host.frame();
    assert.equal(host.rerenders, 1);
    assert.deepEqual(host.projection!.coverage, []);
    host[event](); host.frame();
    assert.equal(host.rerenders, 1);
    section.reprocess(next); host.frame();
    assert.deepEqual(host.renderedRows, [[300], [100]]);
    assert.equal(host.projection!.phase, "settled");
    host.dispose();
  });
}

test("Canvas retained media settles after body changes without a full rerender", async () => {
  const host = await readingViewHarness(media, false, media, "canvas");
  host.section(media); host.frame();
  for (const text of [media + " more", media + " text", media]) {
    host.setHost(text); host.mutate(); host.frame();
    assert.equal(host.projection!.desired!.text, text);
    assert.equal(host.projection!.phase, "settled");
  }
  assert.equal(host.rerenders, 0);
  assert.equal(host.renders.length, 1);
  host.dispose();
});

test("removing the final Canvas layout retires its reader and clears wrapping", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"v":2,"wrap":"right"} -->');
  const host = await readingViewHarness(text, false, text, "canvas");
  const section = host.section(text); host.frame();
  assert.equal(section.wrapping, true);
  host.setHost("Body"); host.layoutChanged(); host.frame();
  assert.equal(section.wrapping, false);
  const observers = host.counts.observers;
  host.section("Body", 0);
  assert.equal(host.counts.observers, observers);
  host.dispose();
});

test("plain reading notes keep host section rendering at startup and on each edit", async () => {
  const host = await readingViewHarness("Body");
  host.section("Body", 0);
  for (const text of ["Body one", "Body two", "Body three"]) { host.setHost(text); host.edit(text); }
  assert.equal(host.rerenders, 0);
  assert.equal(host.counts.observers, 0);
  assert.equal(host.counts.environments, 0);
  assert.equal(host.counts.scrollListeners, 0);
  host.dispose();
});

test("reading confirmation uses one pane lookup per scroll frame and batches stable wrapping classes", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"v":2,"wrap":"right"} -->')
    + "\n" + Array.from({ length: 200 }, (_, index) => `Paragraph ${index}`).join("\n");
  const host = await readingViewHarness(text, false);
  host.section(text);
  for (let line = 4; line < 204; line++) host.section(text, line);
  assert.ok(host.counts.classWrites <= 405);
  host.frame();
  const lookups = host.counts.sectionLookups;
  const classes = host.counts.classWrites;
  host.scroll(); host.frame();
  assert.equal(host.counts.sectionLookups - lookups, 1);
  assert.equal(host.counts.classWrites, classes);
  host.dispose();
});

test("removing the final float clears wrapping classes before retiring the reader", async () => {
  const text = media.replace("<!-- vml -->", '<!-- vml {"v":2,"wrap":"right"} -->');
  const host = await readingViewHarness(text, false);
  const section = host.section(text);
  assert.equal(section.wrapping, true);
  host.setHost("Body"); host.edit("Body");
  assert.equal(section.wrapping, false);
  const observers = host.counts.observers;
  host.section("Body", 0);
  assert.equal(host.counts.observers, observers);
  host.dispose();
});

test("a full layout refresh is consumed before later unrelated body edits", async () => {
  const host = await readingViewHarness(media);
  assert.equal(host.rerenders, 1);
  const resized = media.replace('<!-- vml -->', '<!-- vml {"v":2,"width":0.6} -->');
  host.setHost(resized); host.edit(resized);
  assert.equal(host.rerenders, 2);
  host.setHost(resized + " more"); host.edit(resized + " more");
  assert.equal(host.rerenders, 2);
  host.dispose();
});

test("layout invalidation survives more source events while the host is delayed", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const resized = media.replace('<!-- vml -->', '<!-- vml {"v":2,"width":0.6} -->');
  host.edit(resized); host.edit(resized + " more"); host.tick();
  assert.equal(host.rerenders, 0);
  host.setHost(resized + " more"); host.tick(); host.tick();
  assert.equal(host.rerenders, 1);
  host.setHost(resized + " next"); host.edit(resized + " next");
  assert.equal(host.rerenders, 1);
  host.dispose();
});

test("an external media section arriving before disk reconciliation is retried", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const changed = media.replace("old.png", "new.png");
  host.setHost(changed);
  const section = host.section(changed);
  assert.equal(host.renders.length, 1);
  await host.diskChange(changed);
  assert.deepEqual(host.renders, ["![[old.png]]", "![[new.png]]"]);
  assert.equal(host.rerenders, 0);
  assert.equal(section.watchers, 0);
  section.insert();
  assert.equal(host.renders.length, 2);
  host.dispose();
});

test("a pending section is installed only after its own host matches the desired source", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const changed = media.replace("old.png", "new.png");
  host.section(changed);
  await host.diskChange(changed);
  assert.equal(host.renders.length, 1);
  host.setHost(changed); host.tick();
  assert.deepEqual(host.renders, ["![[old.png]]", "![[new.png]]"]);
  host.dispose();
});

test("destroying a pending section removes it before disk reconciliation", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const changed = media.replace("old.png", "new.png");
  host.setHost(changed);
  const section = host.section(changed);
  section.dispose();
  await host.diskChange(changed);
  assert.deepEqual(host.renders, ["![[old.png]]"]);
  assert.equal(section.watchers, 0);
  host.dispose();
});

test("unloading an older child on a reused section keeps its newer pending callback", async () => {
  const host = await readingViewHarness(media, false);
  host.section(media);
  const first = media.replace("old.png", "first.png");
  const next = media.replace("old.png", "next.png");
  host.setHost(first);
  const section = host.section(first);
  host.setHost(next);
  section.reprocess(next);
  section.unloadChild(0);
  await host.diskChange(next);
  assert.deepEqual(host.renders, ["![[old.png]]", "![[next.png]]"]);
  assert.equal(section.watchers, 0);
  host.dispose();
});
test("a completed host file-open establishes a reader when initial postprocessing preceded preview mode", async () => {
  const text = '<!-- vml -->\n![[a.png]]\n<!-- /vml -->';
  const harness = await readingViewHarness(text, false);
  assert.equal(harness.projection, undefined);
  harness.fileOpened();
  assert.equal(harness.rerenders, 1);
  const projection = harness.projection!;
  harness.fileOpened();
  assert.equal(harness.projection, projection);
  assert.equal(harness.rerenders, 1);
  harness.section(text, 1); harness.frame();
  assert.deepEqual(harness.renders, ['![[a.png]]']);
  harness.dispose();
});
