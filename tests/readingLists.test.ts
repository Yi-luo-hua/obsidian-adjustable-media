import assert from "node:assert/strict";
import { test } from "node:test";
import { mockedModule } from "./support/mockedModule.ts";
import { listPrefix } from "../src/markdown/listPrefix.ts";
import { alignListWhitespace } from "../src/view/readingParagraphs.ts";

class Dom {
  nodeType = 1;
  tagName: string;
  childNodes: Dom[] = [];
  parentElement: Dom | null = null;
  classes = new Set<string>();
  props: Record<string, string> = {};
  attributes: Record<string, string> = {};
  native = { fontSize: "16px", font: "16px sans-serif", paddingInlineStart: "0px", marginInlineStart: "0px", listStyleType: "disc", getPropertyValue: () => "" };
  win?: { getComputedStyle: (el: Dom) => Dom["native"] };
  value = "";
  constructor(tag: string, ...children: Dom[]) { this.tagName = tag; children.forEach(child => this.appendChild(child)); }
  get children(): Dom[] { return this.childNodes.filter(node => node.nodeType === 1); }
  get textContent(): string { return this.value + this.childNodes.map(child => child.textContent).join(""); }
  instanceOf(type: unknown): boolean { return this.nodeType === 1 && type === Dom; }
  matches(selector: string): boolean { return selector.split(",").some(tag => tag.trim().toUpperCase() === this.tagName); }
  closest(selector: string): Dom | null {
    if (this.matches(selector)) return this;
    for (let current = this.parentElement; current; current = current.parentElement) {
      if (current.matches(selector)) return current;
    }
    return null;
  }
  querySelectorAll(selector = "ul,ol"): Dom[] { return this.children.filter(child => child.matches(selector === ":scope > p" ? "p" : "ul,ol")); }
  get data(): string { return this.value; }
  set data(value: string) { this.value = value; }
  querySelector(selector: string): Dom | null { return this.children.find(child => child.hasClass(selector.slice(1))) ?? null; }
  getBoundingClientRect(): { left: number; width: number; right: number } {
    const left = this.parentElement ? this.parentElement.getBoundingClientRect().left + this.parentElement.childNodes.slice(0, this.parentElement.childNodes.indexOf(this)).reduce((sum, child) => sum + measuredWidth(child), 0) : 0;
    return { left, width: measuredWidth(this), right: left + measuredWidth(this) };
  }
  hasAttribute(name: string): boolean { return name in this.attributes; }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
  addClass(name: string): void { this.classes.add(name); }
  hasClass(name: string): boolean { return this.classes.has(name); }
  removeClass(name: string): void { this.classes.delete(name); }
  setCssProps(props: Record<string, string>): void { Object.assign(this.props, props); }
  createDiv({ cls }: { cls: string }): Dom { const el = new Dom("DIV"); el.addClass(cls); return this.appendChild(el); }
  createSpan({ cls, text: value }: { cls: string; text?: string }): Dom {
    const el = new Dom("SPAN"); el.addClass(cls); if (value) el.appendText(value); return this.appendChild(el);
  }
  appendText(value: string): void { this.appendChild(text(value)); }
  remove(): void { if (this.parentElement) this.parentElement.childNodes.splice(this.parentElement.childNodes.indexOf(this), 1); this.parentElement = null; }
  get doc() { return measurementDocument; }
  appendChild(node: Dom): Dom { return this.insertBefore(node, null); }
  insertBefore(node: Dom, before: Dom | null): Dom {
    if (node.parentElement) node.parentElement.childNodes.splice(node.parentElement.childNodes.indexOf(node), 1);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, node); node.parentElement = this; return node;
  }
  replaceWith(...nodes: Dom[]): void {
    const parent = this.parentElement!;
    for (const node of nodes) parent.insertBefore(node, this);
    parent.childNodes.splice(parent.childNodes.indexOf(this), 1); this.parentElement = null;
  }
}

const text = (value: string): Dom => { const node = new Dom(""); node.nodeType = 3; node.value = value; return node; };
// During stylesheet installation a Range omits collapsed whitespace inside an otherwise wide indent span.
const measuredWidth = (el: Dom): number => el.hasClass("cm-indent") ? (/^[ \t\n]*$/.test(el.textContent) ? 0 : 36)
  : el.hasClass("list-bullet") ? 20 : el.nodeType === 3 ? el.value.length * 4 : el.childNodes.reduce((sum, child) => sum + measuredWidth(child), 0);
const measurementDocument = { body: new Dom("BODY"), createRange() {
  let node: Dom;
  return { selectNodeContents(el: Dom) { node = el; }, getBoundingClientRect: () => ({ width: measuredWidth(node), right: measuredWidth(node) }) };
} };
const load = () => mockedModule<{
  wrapReadingLists: (section: unknown, collapse?: undefined, source?: unknown) => () => void;
  wrapPrintLists: (roots: readonly unknown[]) => () => void;
}>(new URL("../src/view/readingLists.ts", import.meta.url), { "../markdown/listPrefix.ts": { listPrefix }, "./readingParagraphs.ts": { alignListWhitespace } }, {
  HTMLElement: Dom, getComputedStyle: (el: Dom) => el.native,
});

test("complete source indent units survive reading-view measurement before plugin CSS is installed", async () => {
  const { wrapReadingLists } = await load();
  const child = new Dom("LI", text("Nested")); child.attributes["data-line"] = "1";
  const parent = new Dom("LI", text("Root"), new Dom("UL", child)); parent.attributes["data-line"] = "0";
  const section = new Dom("DIV", new Dom("UL", parent));
  const stop = wrapReadingLists(section, undefined, { lines: ["- Root", "    - Nested"], from: 0, tabSize: 4, host: section });
  assert.equal(parent.children[0].props["--vml-list-inset"], "1.5em");
  assert.equal(parent.children[0].props["--vml-list-bullet-offset"], "-0.875em");
  assert.equal(child.children[0].props["--vml-list-inset"], "3.75em");
  assert.equal(child.parentElement!.hasClass("vml-rv-list-guided"), true);
  assert.equal(measurementDocument.body.children.length, 0);
  stop();
  assert.equal(child.parentElement!.hasClass("vml-rv-list-guided"), false);
});

test("nested list paragraphs flow independently while native checkbox and text nodes survive cleanup", async () => {
  const { wrapReadingLists } = await load();
  const checkbox = new Dom("INPUT");
  const nested = new Dom("LI", checkbox, text("Nested task")); nested.native.marginInlineStart = "36px";
  const item = new Dom("LI", text("Parent"), new Dom("UL", nested), text("Continuation")); item.native.marginInlineStart = "28px";
  const root = new Dom("UL", item), section = new Dom("DIV", root);
  const before = section.textContent;
  const stop = wrapReadingLists(section);
  const first = item.children[0], nestedRow = nested.children[0];
  assert.equal(first.props["--vml-list-inset"], "1.75em");
  assert.equal(nestedRow.props["--vml-list-inset"], "4em");
  assert.equal(nestedRow.childNodes[0], checkbox);
  assert.equal(item.children[2].props["--vml-list-type"], "none");
  assert.equal(section.textContent, before);
  stop();
  assert.equal(section.textContent, before);
  assert.equal(nested.childNodes[0], checkbox);
  assert.equal(root.classes.size, 0);
});

test("ordered starts, reversed lists and explicit item values keep their displayed ordinals", async () => {
  const { wrapReadingLists } = await load();
  const items = [new Dom("LI", text("One")), new Dom("LI", text("Two")), new Dom("LI", text("Three"))];
  const root = new Dom("OL", ...items); root.attributes = { start: "7", reversed: "" }; items[1].attributes.value = "3";
  wrapReadingLists(new Dom("DIV", root));
  assert.deepEqual(items.map(item => item.children[0].props["--vml-list-ordinal"]), ["7", "3", "2"]);
});

test("ordered markers keep their measured end beside text for quoted and multi-digit prefixes", async () => {
  const { wrapReadingLists } = await load();
  for (const [line, ordinal, quoted, suffix] of [["> 1. First", 1, true, "."], ["12) Twelfth", 12, false, ")"]] as const) {
    const item = new Dom("LI", text("Content")); item.attributes["data-line"] = "0";
    const root = new Dom("OL", item); root.attributes.start = String(ordinal);
    const section = new Dom("DIV", root), stop = wrapReadingLists(section, undefined, { lines: [line], from: 0, tabSize: 4, host: section });
    const row = item.children[0];
    assert.equal(row.hasClass("vml-rv-list-numbered"), true);
    assert.equal(row.hasClass("vml-rv-list-numbered--quoted"), quoted);
    assert.equal(row.props["--vml-list-number-end"], "-0.25em");
    assert.equal(row.props["--vml-list-number-suffix"], JSON.stringify(suffix));
    assert.equal(row.props["--vml-list-ordinal"], String(ordinal));
    stop(); assert.equal(item.children.length, 0);
  }
});

test("reprocessing a retained list does not double-wrap it or let an old lifecycle remove its rows", async () => {
  const { wrapReadingLists } = await load();
  const item = new Dom("LI", text("Same content")), root = new Dom("UL", item), section = new Dom("DIV", root);
  const stopOld = wrapReadingLists(section), row = item.children[0], stopNew = wrapReadingLists(section);
  assert.equal(item.children[0], row);
  stopOld(); stopOld();
  assert.equal(item.children[0], row);
  stopNew();
  assert.equal(item.childNodes[0].nodeType, 3);
});

test("wrapPrintLists scales ordered list inset floor for multi-digit ordinals and marks quoted lists", async () => {
  const { wrapPrintLists } = await load();
  const single = Array.from({ length: 3 }, (_, i) => new Dom("LI", text(`Item ${i + 1}`)));
  const olSingle = new Dom("OL", ...single);
  const twoDigit = Array.from({ length: 12 }, (_, i) => new Dom("LI", text(`Item ${i + 1}`)));
  const olTwoDigit = new Dom("OL", ...twoDigit);
  const threeDigit = [new Dom("LI", text("Hundred"))];
  const olThreeDigit = new Dom("OL", ...threeDigit);
  olThreeDigit.attributes.start = "100";
  const quoted = new Dom("BLOCKQUOTE", olThreeDigit);
  new Dom("DIV", olSingle, olTwoDigit, quoted);

  wrapPrintLists([olSingle, olTwoDigit, olThreeDigit]);

  assert.equal(single[0].children[0].props["--vml-list-inset"], "1.5em");
  assert.equal(single[0].children[0].hasClass("vml-rv-list-numbered"), true);
  assert.equal(single[0].children[0].hasClass("vml-rv-list-numbered--quoted"), false);
  assert.equal(single[0].children[0].props["--vml-list-number-end"], "-0.45em");
  assert.equal(single[0].children[0].props["--vml-list-number-suffix"], JSON.stringify("."));

  assert.equal(twoDigit[0].children[0].props["--vml-list-inset"], "2.1em");
  assert.equal(twoDigit[11].children[0].props["--vml-list-ordinal"], "12");

  assert.equal(threeDigit[0].children[0].props["--vml-list-inset"], "2.7em");
  assert.equal(threeDigit[0].children[0].props["--vml-list-ordinal"], "100");
  assert.equal(threeDigit[0].children[0].hasClass("vml-rv-list-numbered--quoted"), true);
});

test("wrapPrintLists draws nested bullet symbols, preserves task items, and accounts for li paddingInlineStart", async () => {
  const { wrapPrintLists } = await load();
  const deep = new Dom("LI", text("Level 2"));
  const mid = new Dom("LI", text("Level 1"), new Dom("UL", deep));
  const top = new Dom("LI", text("Level 0"), new Dom("UL", mid));
  top.native.paddingInlineStart = "32px"; // 2em at 16px fontSize
  const checkbox = new Dom("INPUT");
  const task = new Dom("LI", checkbox, text("Check me"));
  task.addClass("task-list-item");
  const root = new Dom("UL", top, task);
  new Dom("DIV", root);

  const stop = wrapPrintLists([root]);

  const topRow = top.children[0];
  const midRow = mid.children[0];
  const deepRow = deep.children[0];
  const taskRow = task.children[0];

  assert.equal(topRow.hasClass("vml-rv-list-bulleted"), true);
  assert.equal(topRow.props["--vml-list-bullet"], JSON.stringify("\u2022"));
  assert.equal(topRow.props["--vml-list-inset"], "2em");

  assert.equal(midRow.hasClass("vml-rv-list-bulleted"), true);
  assert.equal(midRow.props["--vml-list-bullet"], JSON.stringify("\u25E6"));
  assert.equal(midRow.props["--vml-list-inset"], "3.5em");

  assert.equal(deepRow.hasClass("vml-rv-list-bulleted"), true);
  assert.equal(deepRow.props["--vml-list-bullet"], JSON.stringify("\u25AA"));
  assert.equal(deepRow.props["--vml-list-inset"], "5em");

  assert.equal(taskRow.hasClass("vml-rv-list-bulleted"), false);
  assert.equal(taskRow.hasClass("vml-rv-list-numbered"), false);
  assert.equal(taskRow.childNodes[0], checkbox);

  stop();
  assert.equal(root.hasClass("vml-rv-list"), false);
  assert.equal(task.childNodes[0], checkbox);
});

test("readingLists uses element's own window getComputedStyle across pop-out and print windows", async () => {
  const { wrapPrintLists, wrapReadingLists } = await load();
  let printWinCalls = 0;
  const printWin = {
    getComputedStyle(el: Dom) {
      printWinCalls++;
      return {
        ...el.native,
        fontSize: "20px",
        paddingInlineStart: el.tagName === "UL" ? "40px" : "20px",
      };
    },
  };
  const printItem = new Dom("LI", text("Print window item"));
  printItem.win = printWin;
  const printList = new Dom("UL", printItem);
  printList.win = printWin;
  new Dom("DIV", printList);

  wrapPrintLists([printList]);
  assert.ok(printWinCalls >= 2);
  // 40px / 20px (ul) + 20px / 20px (li paddingInlineStart) = 3em.
  assert.equal(printItem.children[0].props["--vml-list-inset"], "3em");

  // Reading View path also reads from el.win and ignores li paddingInlineStart (zero regression).
  let rvWinCalls = 0;
  const rvWin = {
    getComputedStyle(el: Dom) {
      rvWinCalls++;
      return {
        ...el.native,
        fontSize: "20px",
        paddingInlineStart: el.tagName === "UL" ? "40px" : "20px",
        marginInlineStart: el.tagName === "LI" ? "10px" : "0px",
      };
    },
  };
  const rvItem = new Dom("LI", text("Reading item"));
  rvItem.win = rvWin;
  const rvList = new Dom("UL", rvItem);
  rvList.win = rvWin;
  const section = new Dom("DIV", rvList);
  wrapReadingLists(section);
  assert.ok(rvWinCalls >= 2);
  // 40px / 20px (ul) + 10px / 20px (li marginInlineStart) = 2.5em (li padding ignored in Reading View).
  assert.equal(rvItem.children[0].props["--vml-list-inset"], "2.5em");
});
