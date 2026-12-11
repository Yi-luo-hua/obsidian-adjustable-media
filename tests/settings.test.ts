import assert from "node:assert/strict";
import { test } from "node:test";
import { mockedModule } from "./support/mockedModule.ts";
import { readGuideRevision } from "../src/guide/state.ts";
import type { VmlSettings, VmlSettingTab } from "../src/settings.ts";

test("default layout alignment defaults left and accepts the three positions", async () => {
  const settings = await mockedModule<{
    readSettings(saved: unknown): VmlSettings;
    VmlSettingTab: new (app: unknown, host: unknown) => VmlSettingTab;
  }>(new URL("../src/settings.ts", import.meta.url), {
    obsidian: { PluginSettingTab: class {}, Setting: class {} },
    "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision },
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
    "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision },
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
    "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision }, "./view/messages.ts": {},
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
    "./guide/guideModal.ts": {}, "./guide/state.ts": { readGuideRevision }, "./view/messages.ts": {},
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
