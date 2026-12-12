import assert from "node:assert/strict";
import { test } from "node:test";
import { history, undo, redo } from "@codemirror/commands";
import { EditorState, StateField, Transaction, type TransactionSpec } from "@codemirror/state";

import { lineChangeEdit } from "../src/commands/plans.ts";
import * as format from "../src/format/v2.ts";
import { planWrap } from "../src/input/insertion.ts";
import { applyEditsToView } from "../src/layout/editorTransaction.ts";
import type { BlockEdit } from "../src/layout/edits.ts";
import { mockedModule } from "./support/mockedModule.ts";

async function harness(initial = "", cursor = initial.length, append = false) {
  let enabled = true;
  let unload: () => void;
  const field = StateField.define({ create: () => ({ file: { path: "test.md" } }), update: value => value });
  const view = {
    state: EditorState.create({ doc: initial, selection: { anchor: cursor }, extensions: [field, history()] }),
    dispatch(spec: TransactionSpec) { this.state = this.state.update(spec).state; },
  };
  const timers = new Map<number, () => void>();
  let id = 0;
  let paste: (event: unknown, target: typeof view) => void;
  let collect: (update: unknown) => void;
  const { autoConvert } = await mockedModule<typeof import("../src/input/autoConvert.ts")>(
    new URL("../src/input/autoConvert.ts", import.meta.url), {
      obsidian: { editorInfoField: field },
      "@codemirror/state": { Transaction, Prec: { highest() {} } },
      "@codemirror/view": { EditorView: {
        domEventHandlers(handlers: { paste: typeof paste }) { paste = handlers.paste; },
        updateListener: { of(listener: typeof collect) { collect = listener; } },
      } },
      "../format/v2.ts": format, "../commands/plans.ts": { lineChangeEdit }, "./insertion.ts": { planWrap },
      "../layout/writeBack.ts": {
        async writeBlockEdits(_app: unknown, _file: unknown, edits: BlockEdit[]) {
          return applyEditsToView(view, edits, false, [], true);
        },
      },
      "../view/messages.ts": {}, "../view/obsidianInternals.ts": {},
    }, { queueMicrotask, window: {
      setTimeout(run: () => void) { timers.set(++id, run); return id; },
      clearTimeout(key: number) { timers.delete(key); },
    } },
  );
  autoConvert({ register(cleanup: () => void) { unload = cleanup; } } as never, () => ({
    enabled, mergeSingleImageWithPrevious: append, defaults: { align: "left", maxWidthPx: 550 },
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
  return { view, paste: paste!, timers, insert, pasteText, disable() { enabled = false; }, unload: () => unload() };
}

test("a second paste during the settling interval keeps both single-image layouts", async () => {
  const { view, timers, paste, insert } = await harness();
  for (const name of ["a.png", "b.png"]) {
    paste({ clipboardData: { files: [{ name, type: "image/png" }] } }, view);
    insert('![[' + name + ']]');
  }
  for (const run of timers.values()) run();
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
