import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, StateField, Transaction, type TransactionSpec } from "@codemirror/state";

import { lineChangeEdit } from "../src/commands/plans.ts";
import * as format from "../src/format/v2.ts";
import { planWrap } from "../src/input/insertion.ts";
import { applyEditsToView } from "../src/layout/editorTransaction.ts";
import type { BlockEdit } from "../src/layout/edits.ts";
import { mockedModule } from "./support/mockedModule.ts";

test("a second paste during the settling interval keeps both single-image layouts", async () => {
  const field = StateField.define({ create: () => ({ file: { path: "test.md" } }), update: value => value });
  const view = {
    state: EditorState.create({ extensions: [field] }),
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
    }, { window: {
      setTimeout(run: () => void) { timers.set(++id, run); return id; },
      clearTimeout(key: number) { timers.delete(key); },
    } },
  );
  autoConvert({ register() {} } as never, () => ({
    enabled: true, mergeSingleImageWithPrevious: false, defaults: { align: "left", maxWidthPx: 550 },
  }));
  for (const name of ["a.png", "b.png"]) {
    paste!({ clipboardData: { files: [{ name, type: "image/png" }] } }, view);
    const tr = view.state.update(view.state.replaceSelection('![[' + name + ']]'));
    view.state = tr.state;
    collect!({ docChanged: true, view, transactions: [tr] });
  }
  for (const run of timers.values()) run();
  assert.equal(timers.size, 0);
  const opener = '<!-- vml {"v":2,"rows":[{"align":"left","maxWidthPx":550}]} -->';
  assert.equal(view.state.doc.toString(), [opener, "![[a.png]]", "<!-- /vml -->",
    opener, "![[b.png]]", "<!-- /vml -->", ""].join("\n"));
});
