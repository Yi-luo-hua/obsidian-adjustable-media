import assert from "node:assert/strict";
import { test } from "node:test";
import { history, undo, redo } from "@codemirror/commands";
import { EditorState, StateEffect, StateField, Transaction, type TransactionSpec } from "@codemirror/state";

import { lineChangeEdit } from "../src/commands/plans.ts";
import * as format from "../src/format/v2.ts";
import { planWrap } from "../src/input/insertion.ts";
import { applyEditsToView } from "../src/layout/editorTransaction.ts";
import type { BlockEdit } from "../src/layout/edits.ts";
import { mockedModule } from "./support/mockedModule.ts";

const viewport = StateEffect.define<number>({ map: (pos, changes) => changes.mapPos(pos) });

async function harness(initial = "", cursor = initial.length, append = false, appendLimit = 4) {
  let enabled = true;
  let unload: () => void;
  const field = StateField.define({ create: () => ({ file: { path: "test.md" } }), update: value => value });
  const view = {
    state: EditorState.create({ doc: initial, selection: { anchor: cursor }, extensions: [field, history()] }),
    top: 0,
    restored: [] as number[],
    scrollSnapshot() { return viewport.of(this.top); },
    dispatch(spec: TransactionSpec) {
      const tr = this.state.update(spec);
      for (const effect of tr.effects) if (effect.is(viewport)) this.restored.push(effect.value);
      this.state = tr.state;
    },
  };
  const timers = new Map<number, () => void>();
  let id = 0;
  let paste: (event: unknown, target: typeof view) => void;
  let drop: typeof paste;
  let collect: (update: unknown) => void;
  const { autoConvert } = await mockedModule<typeof import("../src/input/autoConvert.ts")>(
    new URL("../src/input/autoConvert.ts", import.meta.url), {
      obsidian: { editorInfoField: field },
      "@codemirror/state": { Transaction, Prec: { highest() {} } },
      "@codemirror/view": { EditorView: {
        domEventHandlers(handlers: { paste: typeof paste; drop: typeof drop }) { paste = handlers.paste; drop = handlers.drop; },
        updateListener: { of(listener: typeof collect) { collect = listener; } },
      } },
      "../format/v2.ts": format, "../commands/plans.ts": { lineChangeEdit }, "./insertion.ts": { planWrap },
      "../layout/writeBack.ts": {
        async writeBlockEdits(_app: unknown, _file: unknown, edits: BlockEdit[], options: { pasteScroll?: StateEffect<unknown> }) {
          return applyEditsToView(view, edits, false, [], true, options.pasteScroll);
        },
      },
      "../view/messages.ts": {}, "../view/obsidianInternals.ts": {},
    }, { queueMicrotask, window: {
      setTimeout(run: () => void) { timers.set(++id, run); return id; },
      clearTimeout(key: number) { timers.delete(key); },
    } },
  );
  autoConvert({ register(cleanup: () => void) { unload = cleanup; } } as never, () => ({
    enabled, mergeSingleImageWithPrevious: append, appendLimit, defaults: { align: "left", maxWidthPx: 550 },
  }));
  function insert(text: string, userEvent?: string) {
    const tr = view.state.update(view.state.replaceSelection(text), { userEvent });
    view.state = tr.state;
    collect({ docChanged: true, view, transactions: [tr] });
  }
  function pasteText(text: string) {
    paste({ clipboardData: { files: [] } }, view);
    insert(text, "input.paste");
  }
  return { view, paste: paste!, drop: drop!, timers, insert, pasteText, disable() { enabled = false; }, unload: () => unload() };
}

test("a screenshot wraps after the editor update without a timer and undoes in one step", async () => {
  const { view, timers, paste, insert } = await harness();
  paste({ clipboardData: { files: [{ name: "image.png", type: "image/png" }] } }, view);
  const raw = "![[Pasted image 123.png]]";
  insert(raw);
  assert.equal(view.state.doc.toString(), raw);
  await Promise.resolve();
  assert.equal(timers.size, 0);
  const wrapped = view.state.doc.toString();
  assert.ok(wrapped.endsWith("\n" + raw + "\n<!-- /vml -->\n"));
  const target = () => ({ state: view.state, dispatch: (tr: Transaction) => { view.state = tr.state; } });
  assert.ok(undo(target()));
  assert.equal(view.state.doc.toString(), raw);
  assert.ok(redo(target()));
  assert.equal(view.state.doc.toString(), wrapped);
});

test("a known file batch converts as soon as all its embeds arrive", async () => {
  const { view, timers, drop, insert } = await harness();
  drop({ dataTransfer: { files: ["a.png", "b.png"].map(name => ({ name, type: "image/png" })) } }, view);
  insert("![[a.png]]\n\n");
  await Promise.resolve();
  assert.equal(view.state.doc.toString(), "![[a.png]]\n\n");
  assert.equal(timers.size, 1);
  insert("![[b.png]]");
  await Promise.resolve();
  assert.equal(timers.size, 0);
  assert.equal(view.state.doc.toString(), "<!-- vml -->\n![[a.png]] ![[b.png]]\n<!-- /vml -->\n");
});

test("a drop with unknown file count still groups successive insertions", async () => {
  const { view, timers, drop, insert } = await harness();
  drop({ dataTransfer: { files: [] } }, view);
  insert("![[a.png]]\n\n");
  await Promise.resolve();
  insert("![[b.png]]");
  await Promise.resolve();
  assert.equal(timers.size, 1);
  for (const run of timers.values()) run();
  assert.equal(view.state.doc.toString(), "<!-- vml -->\n![[a.png]] ![[b.png]]\n<!-- /vml -->\n");
});

test("unloading or changing the document invalidates queued screenshot conversion", async () => {
  for (const action of ["unload", "edit", "disable"]) {
    const h = await harness();
    h.paste({ clipboardData: { files: [{ name: "image.png", type: "image/png" }] } }, h.view);
    h.insert("![[a.png]]");
    if (action === "unload") h.unload();
    if (action === "edit") h.insert("\nbody", "input.type");
    if (action === "disable") h.disable();
    await Promise.resolve();
    assert.equal(h.view.state.doc.toString(), action === "edit" ? "![[a.png]]\nbody" : "![[a.png]]");
    assert.equal(h.timers.size, 0);
  }
});

test("a second paste before the microtask keeps both single-image layouts", async () => {
  const { view, timers, paste, insert } = await harness();
  for (const name of ["a.png", "b.png"]) {
    paste({ clipboardData: { files: [{ name, type: "image/png" }] } }, view);
    insert('![[' + name + ']]');
  }
  await Promise.resolve();
  assert.equal(timers.size, 0);
  const opener = '<!-- vml {"v":2,"imageFrame":true,"align":"left","rows":[{"align":"left","maxWidthPx":550}]} -->';
  assert.equal(view.state.doc.toString(), [opener, "![[a.png]]", "<!-- /vml -->",
    opener, "![[b.png]]", "<!-- /vml -->", ""].join("\n"));
});

test("pasted image embeds keep their exact text and undo once to the plain paste", async () => {
  const { view, pasteText } = await harness("before\n\n\nafter", 8);
  const raw = "![[image name.png|别名]]";
  pasteText(raw);
  await Promise.resolve();
  const wrapped = 'before\n\n<!-- vml {"v":2,"imageFrame":true,"align":"left","rows":[{"align":"left","maxWidthPx":550}]} -->\n' + raw + '\n<!-- /vml -->\n\nafter';
  assert.equal(view.state.doc.toString(), wrapped);
  const target = () => ({ state: view.state, dispatch: (tr: Transaction) => { view.state = tr.state; } });
  assert.ok(undo(target()));
  assert.equal(view.state.doc.toString(), "before\n\n" + raw + "\nafter");
  assert.ok(redo(target()));
  assert.equal(view.state.doc.toString(), wrapped);
});

test("image-only Markdown pastes respect widths, batches and consecutive appending", async () => {
  for (const append of [false, true]) {
    const { view, pasteText } = await harness("", 0, append);
    pasteText("![Alt|300](folder/pic.jpg)");
    await Promise.resolve();
    const first = '<!-- vml {"v":2,"imageFrame":true,"align":"left","rows":[{"align":"left"}]} -->\n![Alt|300](folder/pic.jpg)\n<!-- /vml -->\n';
    assert.equal(view.state.doc.toString(), first);
    pasteText("![[next.png]]");
    await Promise.resolve();
    assert.equal(view.state.doc.toString(), append
      ? "<!-- vml {\"v\":2,\"align\":\"left\"} -->\n![Alt|300](folder/pic.jpg) ![[next.png]]\n<!-- /vml -->\n"
      : first + '<!-- vml {"v":2,"imageFrame":true,"align":"left","rows":[{"align":"left","maxWidthPx":550}]} -->\n![[next.png]]\n<!-- /vml -->\n');
  }
  const { view, pasteText } = await harness();
  pasteText("![[a.png]]\n\n![b](https://example.org/b.jpg)\n");
  await Promise.resolve();
  assert.equal(view.state.doc.toString(), "<!-- vml -->\n![[a.png]] ![b](https://example.org/b.jpg)\n<!-- /vml -->\n");
});

test("consecutive screenshots and image links wrap at the selected limit in the same block", async () => {
  for (const [limit, expected] of [
    [1, [1, 1, 1, 1, 1, 1, 1, 1, 1]], [2, [2, 2, 2, 2, 1]], [3, [3, 3, 3]], [4, [4, 4, 1]],
    [5, [5, 4]], [6, [6, 3]], [7, [7, 2]], [8, [8, 1]],
  ] as const) {
    const { view, paste, insert, pasteText } = await harness("", 0, true, limit);
    const images = Array.from({ length: 9 }, (_, i) => `![[image ${i}.png]]`);
    for (const [i, raw] of images.entries()) {
      if (i % 2) pasteText(raw);
      else {
        paste({ clipboardData: { files: [{ name: "image.png", type: "image/png" }] } }, view);
        insert(raw);
      }
      await Promise.resolve();
    }
    const text = view.state.doc.toString();
    const blocks = format.findV2Blocks(text.split("\n"));
    assert.equal(blocks.length, 1);
    assert.deepEqual(blocks[0].rows.map(row => row.embeds.length), expected);
    assert.deepEqual(blocks[0].rows.flatMap(row => row.embeds.map(embed => embed.raw)), images);
    if (limit === 1) assert.ok(blocks[0].meta.rows.every(row => row.maxWidthPx === 550 && row.align === "left"));
    const target = () => ({ state: view.state, dispatch: (tr: Transaction) => { view.state = tr.state; } });
    assert.ok(undo(target()));
    assert.ok(view.state.doc.toString().endsWith("<!-- /vml -->\n" + images[8]));
    assert.ok(redo(target()));
    assert.equal(view.state.doc.toString(), text);
  }
});

test("consecutive image pastes keep the viewport from before the temporary embed scroll", async () => {
  const prefix = "Heading\n\n";
  const { view, pasteText } = await harness(prefix + "\n\nTail", prefix.length, true);
  for (let count = 1; count <= 12; count++) {
    view.top = count % 2 ? 0 : prefix.length;
    const before = view.top;
    pasteText("![[a.png]]");
    view.top = view.state.selection.main.head;
    await Promise.resolve();
    assert.equal(view.restored.length, count);
    assert.equal(view.restored.at(-1), before);
    const blocks = format.findV2Blocks(view.state.doc.toString().split("\n"));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].rows.flatMap(row => row.embeds).length, count);
    assert.equal(view.state.doc.lineAt(view.state.selection.main.head).number, blocks[0].closeLine + 2);
  }
});

test("a paste viewport anchor after the replaced lines maps through the wrap", async () => {
  const { view, pasteText } = await harness("\n\nTail", 0);
  view.top = "![[a.png]]\n\n".length;
  pasteText("![[a.png]]");
  await Promise.resolve();
  assert.deepEqual(view.restored, [view.state.doc.toString().indexOf("Tail")]);
});

test("pastes with prose, partial lines, or protected Markdown stay untouched", async () => {
  for (const [before, text, after] of [
    ["prefix ", "![[a.png]]", ""], ["", "![[a.png]]", " suffix"], ["![[keep.png]]", "![[a.png]]", ""],
    ["", "intro\n![[a.png]]", ""], ["", "![[a.png]]\ntail", ""], ["", "![[note]]", ""],
    ["", "![[a.png]]\n![[clip.mp4]]", ""], ["", "  ![[a.png]]", ""],
    ["---\n", "![[a.png]]", "\n---"], ["~~~\n", "![[a.png]]", "\n~~~"],
    ["$$\n", "![[a.png]]", "\n$$"], ["%%\n", "![[a.png]]", "\n%%"],
    ["<!-- vml -->\n", "![[a.png]]", "\n<!-- /vml -->"],
  ]) {
    const { view, pasteText } = await harness(before + after, before.length);
    pasteText(text);
    await Promise.resolve();
    assert.equal(view.state.doc.toString(), before + text + after);
    assert.deepEqual(view.restored, []);
  }
});

test("typing, disabled conversion, unload and edits after paste cannot trigger a stale wrap", async () => {
  for (const action of ["type", "disabled", "unload", "edit", "switch off"]) {
    const h = await harness();
    if (action === "disabled") h.disable();
    if (action === "type") h.insert("![[a.png]]", "input.type");
    else h.pasteText("![[a.png]]");
    if (action === "unload") h.unload();
    if (action === "edit") h.insert("![[b.png]]", "input.type");
    if (action === "switch off") h.disable();
    await Promise.resolve();
    assert.equal(h.view.state.doc.toString(), action === "edit" ? "![[a.png]]![[b.png]]" : "![[a.png]]", action);
  }
});
