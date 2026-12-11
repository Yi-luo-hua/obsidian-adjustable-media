import assert from "node:assert/strict";
import { test } from "node:test";
import { RELEASE_NOTES_VERSION, shouldShowReleaseNotes } from "../src/guide/releaseState.ts";
import { GUIDE_REVISION, shouldShowGuide } from "../src/guide/state.ts";
import { mockedModule } from "./support/mockedModule.ts";

test("update notes appear once for their bundled version", () => {
  assert.equal(shouldShowReleaseNotes("", RELEASE_NOTES_VERSION), true);
  assert.equal(shouldShowReleaseNotes("1.1.0", RELEASE_NOTES_VERSION), true);
  assert.equal(shouldShowReleaseNotes(RELEASE_NOTES_VERSION, RELEASE_NOTES_VERSION), false);
  assert.equal(shouldShowReleaseNotes(RELEASE_NOTES_VERSION, "1.1.0"), false);
});

for (const scenario of [
  { name: "existing users see update notes and persist the version", seen: "", guide: GUIDE_REVISION, updates: 1, guides: 0, unload: false },
  { name: "upgrading from 1.1.0 shows the release notes", seen: "1.1.0", guide: GUIDE_REVISION, updates: 1, guides: 0, unload: false },
  { name: "reloading the same release does not show update notes again", seen: RELEASE_NOTES_VERSION, guide: GUIDE_REVISION, updates: 0, guides: 0, unload: false },
  { name: "first-use guide does not stack an update modal", seen: "", guide: 0, updates: 0, guides: 1, unload: false },
  { name: "unloading before layout readiness prevents automatic modals", seen: "", guide: GUIDE_REVISION, updates: 0, guides: 0, unload: true },
]) {
  test(scenario.name, async () => {
    let ready = (): void => {};
    let updates = 0, guides = 0;
    const settings = { guideRevision: scenario.guide, lastSeenReleaseNotes: scenario.seen };
    class Plugin {
      app = { workspace: {
        containerEl: { ownerDocument: { body: { setCssProps() {}, toggleClass() {} } } },
        onLayoutReady(callback: () => void) { ready = callback; },
        on() {},
        iterateAllLeaves() {},
      } };
      manifest = { version: RELEASE_NOTES_VERSION };
      persisted: typeof settings | null = null;
      cleanups: Array<() => void> = [];
      commands: Array<{ id: string; callback: () => void }> = [];
      async loadData(): Promise<typeof settings> { return { ...settings }; }
      async saveData(value: typeof settings): Promise<void> { this.persisted = { ...value }; }
      addSettingTab(): void {}
      registerEditorExtension(): void {}
      registerEvent(): void {}
      register(callback: () => void): void { this.cleanups.push(callback); }
      addCommand(command: { id: string; callback: () => void }): void { this.commands.push(command); }
    }
    class Guide { open(): void { guides++; } close(): void {} }
    class Updates { open(): void { updates++; } close(): void {} }
    let exportDisposed = 0;
    let mediaRefreshRegistered = 0;
    const loaded = await mockedModule<{ default: new () => Plugin & { api?: { exportV1: { version: number } }; onload(): Promise<void> } }>(new URL("../main.ts", import.meta.url), {
      obsidian: { Plugin },
      "./styles.css": "",
      "./src/commands/register.ts": { registerCommands: () => {} },
      "./src/input/autoConvert.ts": { autoConvert: () => [] },
      "./src/view/crossrefView.ts": { crossrefExtension: () => [], registerCrossrefs: () => {}, setRefLanguage: () => {} },
      "./src/settings.ts": { DEFAULT_SETTINGS: {}, readSettings: (value: unknown) => value, VmlSettingTab: class {} },
      "./src/view/imageMenu.ts": { registerImageMenu: () => {} },
      "./src/view/tableMenu.ts": { registerTableMenu: () => {} },
      "./src/view/layoutTouch.ts": { registerLayoutTouch: () => {} },
      "./src/view/cornerInput.ts": { registerCornerInputGuard: () => {} },
      "./src/view/calloutImages.ts": { calloutImageExtension: () => [], registerCalloutImages: () => {} },
      "./src/view/layoutView.ts": { invalidateMediaSize: () => {}, setAltCaptions: () => {}, setDefaultLayoutAlign: () => false },
      "./src/view/livePreview.ts": { livePreviewExtension: () => [], redrawLayouts: () => {}, refreshLayoutHighlights: () => {} },
      "./src/view/mediaRefresh.ts": { registerMediaRefresh: () => { mediaRefreshRegistered += 1; } },
      "./src/view/plainDrag.ts": { plainMediaDrag: () => [] },
      "./src/view/plainWebEmbeds.ts": { plainWebEmbeds: () => [] },
      "./src/view/readingView.ts": { registerReadingView: () => ({ refreshHighlights() {}, refreshLayouts() {} }) },
      "./src/view/modeScroll.ts": { registerModeScroll: () => {} },
      "./src/view/staticExport.ts": {
        createExportApi: () => ({
          api: { exportV1: { version: 1, render: () => ({ ready: Promise.resolve(), dispose() {} }) } },
          dispose() { exportDisposed += 1; },
        }),
      },
      "./src/guide/guideModal.ts": { GuideModal: Guide },
      "./src/guide/state.ts": { GUIDE_REVISION, shouldShowGuide },
      "./src/guide/releaseModal.ts": { ReleaseNotesModal: Updates },
      "./src/guide/releaseState.ts": { shouldShowReleaseNotes },
      "./src/view/messages.ts": { setUiLanguage: () => {}, t: (key: string) => key },
    });
    const plugin = new loaded.default();
    await plugin.onload();
    assert.equal(plugin.api?.exportV1.version, 1);
    assert.equal(mediaRefreshRegistered, 1);
    if (scenario.unload) {
      plugin.cleanups.forEach(cleanup => cleanup());
      assert.equal(plugin.api, undefined);
      assert.equal(exportDisposed, 1);
    }
    ready();
    await Promise.resolve();
    assert.equal(updates, scenario.updates);
    assert.equal(guides, scenario.guides);
    if (updates || guides) assert.equal(plugin.persisted?.lastSeenReleaseNotes, RELEASE_NOTES_VERSION);
    else assert.equal(plugin.persisted, null);
    if (!scenario.unload) {
      plugin.commands.find(command => command.id === "show-release-notes")!.callback();
      assert.equal(updates, scenario.updates + 1, "manual command remains available");
    }
  });
}
