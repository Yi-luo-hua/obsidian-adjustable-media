import assert from "node:assert/strict";
import { test } from "node:test";
import { mockedModule } from "./support/mockedModule.ts";
import * as format from "../src/format/v2.ts";
import { readGuideRevision } from "../src/guide/state.ts";
import type { VmlSettings, VmlSettingTab } from "../src/settings.ts";

test("default layout alignment defaults left and accepts the three positions", async () => {
  const settings = await mockedModule<{
    readSettings(saved: unknown): VmlSettings;
    VmlSettingTab: new (app: unknown, host: unknown) => VmlSettingTab;
  }>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./format/v2.ts": format, "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision },
    "./view/messages.ts": { t: (key: string) => key },
  });
  assert.equal(settings.readSettings({}).defaultLayoutAlign, "left");
  assert.equal(settings.readSettings({ defaultLayoutAlign: "justify" }).defaultLayoutAlign, "left");
  const host = { settings: settings.readSettings({}), saved: "", async saveSettings() { this.saved = JSON.stringify(this.settings); } };
  const tab = new settings.VmlSettingTab({}, host);
  const setting = tab.getSettingDefinitions().find(item => "name" in item && item.name === "settingDefaultLayoutAlign");
  assert.ok(setting);
  for (const value of ["center", "right", "left"]) {
    await tab.setControlValue("defaultLayoutAlign", value);
    assert.equal(tab.getControlValue("defaultLayoutAlign"), value);
    assert.equal(settings.readSettings(JSON.parse(host.saved)).defaultLayoutAlign, value);
  }
  await tab.setControlValue("defaultLayoutAlign", true);
  assert.equal(tab.getControlValue("defaultLayoutAlign"), "left");
});

test("media layout side padding defaults to zero and saves a bounded pixel value", async () => {
  const settings = await mockedModule<{
    readSettings(saved: unknown): VmlSettings;
    VmlSettingTab: new (app: unknown, host: unknown) => VmlSettingTab;
  }>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./format/v2.ts": format, "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision },
    "./view/messages.ts": { t: (key: string) => key },
  });
  const host = { settings: settings.readSettings({}), saved: "", async saveSettings() { this.saved = JSON.stringify(this.settings); } };
  const tab = new settings.VmlSettingTab({}, host);
  assert.equal(tab.getControlValue("mediaLayoutSidePadding"), 0);
  assert.equal(settings.readSettings({ mediaLayoutSidePadding: "12" }).mediaLayoutSidePadding, 0);
  assert.equal(settings.readSettings({ mediaLayoutSidePadding: -2 }).mediaLayoutSidePadding, 0);
  await tab.setControlValue("mediaLayoutSidePadding", 12);
  assert.equal(tab.getControlValue("mediaLayoutSidePadding"), 12);
  assert.equal(settings.readSettings(JSON.parse(host.saved)).mediaLayoutSidePadding, 12);
  await tab.setControlValue("mediaLayoutSidePadding", 25);
  assert.equal(tab.getControlValue("mediaLayoutSidePadding"), 24);
});

test("persistent layout highlighting defaults off and both saved choices survive", async () => {
  const settings = await mockedModule<{
    readSettings(saved: unknown): { keepLayoutHighlight: boolean; showReadingLayoutHighlight: boolean; lastSeenReleaseNotes: string };
    VmlSettingTab: new (app: unknown, host: unknown) => {
      setControlValue(key: string, value: unknown): Promise<void>;
      getControlValue(key: string): unknown;
    };
  }>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./format/v2.ts": format, "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision }, "./view/messages.ts": {},
  });
  for (const saved of [undefined, {}, { autoConvert: true }, { keepLayoutHighlight: "false" }]) {
    assert.equal(settings.readSettings(saved).keepLayoutHighlight, false);
    assert.equal(settings.readSettings(saved).showReadingLayoutHighlight, false);
    assert.equal(settings.readSettings(saved).lastSeenReleaseNotes, "");
  }
  assert.equal(settings.readSettings({ lastSeenReleaseNotes: "0.7.2" }).lastSeenReleaseNotes, "0.7.2");
  assert.equal(settings.readSettings({ lastSeenReleaseNotes: false }).lastSeenReleaseNotes, "");
  const host = { settings: settings.readSettings({}), saved: "", async saveSettings() { this.saved = JSON.stringify(this.settings); } };
  const tab = new settings.VmlSettingTab({}, host);
  for (const value of [false, true]) {
    await tab.setControlValue("keepLayoutHighlight", value);
    assert.equal(tab.getControlValue("keepLayoutHighlight"), value);
    assert.equal(settings.readSettings(JSON.parse(host.saved)).keepLayoutHighlight, value);
  }
  for (const value of [true, false]) {
    await tab.setControlValue("showReadingLayoutHighlight", value);
    assert.equal(tab.getControlValue("showReadingLayoutHighlight"), value);
    const saved = settings.readSettings(JSON.parse(host.saved));
    assert.equal(saved.showReadingLayoutHighlight, value);
    assert.equal(saved.keepLayoutHighlight, true);
  }
});

test("alt captions default off and a saved choice survives", async () => {
  const settings = await mockedModule<{
    readSettings(saved: unknown): { altCaptions: boolean };
    VmlSettingTab: new (app: unknown, host: unknown) => {
      setControlValue(key: string, value: unknown): Promise<void>;
      getControlValue(key: string): unknown;
    };
  }>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./format/v2.ts": format, "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision }, "./view/messages.ts": {},
  });
  for (const saved of [undefined, {}, { altCaptions: "true" }, { altCaptions: 1 }]) {
    assert.equal(settings.readSettings(saved).altCaptions, false);
  }
  const host = { settings: settings.readSettings({}), saved: "", async saveSettings() { this.saved = JSON.stringify(this.settings); } };
  const tab = new settings.VmlSettingTab({}, host);
  for (const value of [true, false]) {
    await tab.setControlValue("altCaptions", value);
    assert.equal(tab.getControlValue("altCaptions"), value);
    assert.equal(settings.readSettings(JSON.parse(host.saved)).altCaptions, value);
  }
});

test("the consecutive image limit defaults to four and saves the selected dropdown value", async () => {
  const settings = await mockedModule<typeof import("../src/settings.ts")>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./format/v2.ts": format, "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision }, "./view/messages.ts": { t: (key: string) => key },
  });
  for (const invalid of [undefined, 0, 9, -1, 1.5, true, "invalid"]) {
    assert.equal(settings.readSettings({ autoConvertAppendLimit: invalid }).autoConvertAppendLimit, 4);
  }
  const host = { settings: settings.readSettings({}), saved: "", async saveSettings() { this.saved = JSON.stringify(this.settings); } };
  const tab = new settings.VmlSettingTab({} as never, host as never);
  const def = tab.getSettingDefinitions().find(d => "name" in d && d.name === "settingAutoConvertAppendLimit");
  assert.ok(def && "control" in def && def.control?.type === "dropdown");
  const choices = ["1", "2", "3", "4", "5", "6", "7", "8"];
  assert.deepEqual(Object.keys(def.control.options), choices);
  assert.equal(tab.getControlValue("autoConvertAppendLimit"), "4");
  for (const n of choices) {
    await tab.setControlValue("autoConvertAppendLimit", n);
    assert.equal(tab.getControlValue("autoConvertAppendLimit"), n);
    assert.equal(settings.readSettings(JSON.parse(host.saved)).autoConvertAppendLimit, Number(n));
  }
});

test("single-image settings validate saved values and commit the width field at the right time", async () => {
  const settings = await mockedModule<typeof import("../src/settings.ts")>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./format/v2.ts": format, "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision }, "./view/messages.ts": { t: (key: string) => key },
  });
  for (const invalid of [null, true, 0, -1, " ", "abc", Infinity, {}]) assert.equal(settings.normalizeDefaultImageMaxWidth(invalid), null);
  for (const [input, px] of [[" 300.5 ", 301], [1, 50], ["9000", 4000]] as const) assert.equal(settings.normalizeDefaultImageMaxWidth(input), px);
  const initial = settings.readSettings({ autoConvertAppend: 1, defaultImageAlign: "up", defaultImageMaxWidth: "invalid" });
  assert.equal(initial.autoConvertAppend, true);
  assert.equal(initial.defaultImageAlign, "center");
  assert.equal(initial.defaultImageMaxWidth, null);
  const host = { settings: initial, saves: 0, async saveSettings() { this.saves++; } };
  const tab = new settings.VmlSettingTab({} as never, host as never);
  await tab.setControlValue("autoConvertAppend", false);
  await tab.setControlValue("defaultImageAlign", "right");
  await tab.setControlValue("defaultImageMaxWidth", "320");
  const saved = settings.readSettings(host.settings);
  assert.equal(saved.autoConvertAppend, false);
  assert.equal(saved.autoConvert, false);
  assert.equal(saved.defaultImageAlign, "right");
  assert.equal(saved.defaultImageMaxWidth, 320);

  const defs = tab.getSettingDefinitions();
  const field = defs.find(def => "name" in def && def.name === "settingDefaultImageMaxWidth");
  assert.ok(field && "render" in field && field.render);
  const listeners = new Map<string, () => void>();
  let onInput: (value: string) => Promise<void>;
  const text = {
    value: "", inputEl: { inputMode: "", addEventListener(key: string, cb: () => void) { listeners.set(key, cb); } },
    setPlaceholder() { return this; }, setValue(value: string) { this.value = value; return this; },
    getValue() { return this.value; }, onChange(cb: typeof onInput) { onInput = cb; return this; },
  };
  field.render({ addText: (cb: (input: typeof text) => void) => cb(text) } as never, {} as never);
  assert.equal(text.inputEl.inputMode, "numeric");
  assert.equal(text.value, "320");
  for (const [input, interim, final, event] of [
    ["4", 320, 50, "blur"], ["abc", 50, 50, "change"], ["0", 50, 50, "blur"],
    ["9001", 50, 4000, "change"], ["251.6", 4000, 252, "blur"], [" 600 ", 600, 600, "blur"], [" ", null, null, "blur"],
  ] as const) {
    const previous = host.settings.defaultImageMaxWidth, saves = host.saves;
    text.value = input;
    await onInput!(input);
    assert.equal(text.value, input);
    assert.equal(host.settings.defaultImageMaxWidth, interim);
    if (interim === previous) assert.equal(host.saves, saves);
    listeners.get(event)!();
    assert.equal(tab.getControlValue("defaultImageMaxWidth"), final);
    assert.equal(text.value, String(final ?? ""));
  }
});
