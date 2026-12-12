import { PluginSettingTab, Setting, type App, type Plugin, type SettingDefinitionItem } from "obsidian";

import { DEFAULT_EMBEDS_PER_ROW, MAX_APPENDED_IMAGES_PER_ROW, MIN_IMAGE_MAX_WIDTH, MAX_IMAGE_MAX_WIDTH, isAlign, type Align } from "./format/v2.ts";
import { GuideModal } from "./guide/guideModal.ts";
import { readGuideRevision } from "./guide/state.ts";
import type { RefLanguageSetting } from "./view/crossrefView.ts";
import { t, type UiLanguageSetting } from "./view/messages.ts";

export interface VmlSettings {
  /** Wrap dropped or pasted media in a layout. Off by default, since it changes the note. */
  autoConvert: boolean;
  defaultLayoutAlign: Align;
  autoConvertAppend: boolean;
  autoConvertAppendLimit: number;
  defaultImageAlign: Align;
  defaultImageMaxWidth: number | null;
  /** Keep the normal editing frame visible even when the caret is elsewhere. */
  keepLayoutHighlight: boolean;
  showReadingLayoutHighlight: boolean;
  layoutBorderColor: string | null;
  /** Extra space outside each side of the highlight, in CSS pixels. */
  mediaLayoutSidePadding: number;
  /** The language of the numbers of figures, tables and equations; auto follows Obsidian's. */
  refLanguage: RefLanguageSetting;
  /** The display language of plugin menus and UI; auto follows Obsidian's. */
  uiLanguage: UiLanguageSetting;
  /** Items without a caption of their own show the alt text or alias of their image or video. */
  altCaptions: boolean;
  guideRevision: number;
  lastSeenReleaseNotes: string;
}

export const DEFAULT_SETTINGS: VmlSettings = {
  autoConvert: false,
  defaultLayoutAlign: "left",
  autoConvertAppend: true,
  autoConvertAppendLimit: DEFAULT_EMBEDS_PER_ROW,
  defaultImageAlign: "center",
  defaultImageMaxWidth: null,
  keepLayoutHighlight: false,
  showReadingLayoutHighlight: false,
  layoutBorderColor: null,
  mediaLayoutSidePadding: 0,
  refLanguage: "auto",
  uiLanguage: "auto",
  altCaptions: false,
  guideRevision: 0,
  lastSeenReleaseNotes: "",
};

const REF_LANGUAGES: readonly RefLanguageSetting[] = ["auto", "en", "zh"];
const UI_LANGUAGES: readonly UiLanguageSetting[] = ["auto", "en", "zh"];
const MAX_MEDIA_LAYOUT_SIDE_PADDING = 24;
const APPEND_LIMITS = Array.from({ length: MAX_APPENDED_IMAGES_PER_ROW }, (_, index) => index + 1);
const APPEND_LIMIT_OPTIONS = Object.fromEntries(APPEND_LIMITS.map(n => [n, String(n)]));

function readMediaLayoutSidePadding(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(MAX_MEDIA_LAYOUT_SIDE_PADDING, Math.round(value)))
    : DEFAULT_SETTINGS.mediaLayoutSidePadding;
}

export function normalizeDefaultImageMaxWidth(value: unknown): number | null {
  const px = typeof value === "string" ? Number(value.trim()) : value;
  return typeof px === "number" && Number.isFinite(px) && px > 0
    ? Math.max(MIN_IMAGE_MAX_WIDTH, Math.min(MAX_IMAGE_MAX_WIDTH, Math.round(px))) : null;
}

/** Reads only the keys this version knows; anything else in the saved data is dropped. */
export function readSettings(saved: unknown): VmlSettings {
  const record = typeof saved === "object" && saved !== null ? saved as Record<string, unknown> : {};
  const refLanguage = REF_LANGUAGES.find((language) => language === record.refLanguage);
  const uiLanguage = UI_LANGUAGES.find((language) => language === record.uiLanguage);
  return {
    autoConvert: typeof record.autoConvert === "boolean" ? record.autoConvert : DEFAULT_SETTINGS.autoConvert,
    defaultLayoutAlign: isAlign(record.defaultLayoutAlign) ? record.defaultLayoutAlign : DEFAULT_SETTINGS.defaultLayoutAlign,
    autoConvertAppend: typeof record.autoConvertAppend === "boolean" ? record.autoConvertAppend : DEFAULT_SETTINGS.autoConvertAppend,
    autoConvertAppendLimit: APPEND_LIMITS.find(n => n === record.autoConvertAppendLimit) ?? DEFAULT_SETTINGS.autoConvertAppendLimit,
    defaultImageAlign: isAlign(record.defaultImageAlign) ? record.defaultImageAlign : DEFAULT_SETTINGS.defaultImageAlign,
    defaultImageMaxWidth: normalizeDefaultImageMaxWidth(record.defaultImageMaxWidth),
    keepLayoutHighlight: typeof record.keepLayoutHighlight === "boolean" ? record.keepLayoutHighlight : DEFAULT_SETTINGS.keepLayoutHighlight,
    showReadingLayoutHighlight: record.showReadingLayoutHighlight === true,
    layoutBorderColor: typeof record.layoutBorderColor === "string" && /^#[0-9a-f]{6}$/i.test(record.layoutBorderColor)
      ? record.layoutBorderColor
      : null,
    mediaLayoutSidePadding: readMediaLayoutSidePadding(record.mediaLayoutSidePadding),
    refLanguage: refLanguage ?? DEFAULT_SETTINGS.refLanguage,
    uiLanguage: uiLanguage ?? DEFAULT_SETTINGS.uiLanguage,
    altCaptions: record.altCaptions === true,
    guideRevision: readGuideRevision(record.guideRevision),
    lastSeenReleaseNotes: typeof record.lastSeenReleaseNotes === "string" ? record.lastSeenReleaseNotes : "",
  };
}

interface SettingsHost extends Plugin {
  settings: VmlSettings;
  saveSettings(): Promise<void>;
}

export class VmlSettingTab extends PluginSettingTab {
  private readonly host: SettingsHost;
  private guide: GuideModal | null = null;

  constructor(app: App, host: SettingsHost) {
    super(app, host);
    this.host = host;
  }

  /** Opens the feature overview modal, closing any previous instance to avoid stacking. */
  private openGuide(): void {
    this.guide?.close();
    this.guide = new GuideModal(this.app);
    this.guide.open();
  }

  /**
   * Obsidian 1.13 and later render the tab from these definitions, which also makes the settings
   * findable in the settings search. Older versions ignore this and call display() below.
   */
  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: t("settingUiLanguage"),
        desc: t("settingUiLanguageDesc"),
        control: { type: "dropdown", key: "uiLanguage", defaultValue: DEFAULT_SETTINGS.uiLanguage, options: this.uiLanguageOptions() },
      },
      {
        name: t("settingAutoConvert"),
        desc: t("settingAutoConvertDesc"),
        control: { type: "toggle", key: "autoConvert", defaultValue: DEFAULT_SETTINGS.autoConvert },
      },
      {
        name: t("settingAutoConvertAppend"),
        desc: t("settingAutoConvertAppendDesc"),
        control: { type: "toggle", key: "autoConvertAppend", defaultValue: DEFAULT_SETTINGS.autoConvertAppend },
      },
      {
        name: t("settingAutoConvertAppendLimit"),
        desc: t("settingAutoConvertAppendLimitDesc"),
        control: { type: "dropdown", key: "autoConvertAppendLimit", options: APPEND_LIMIT_OPTIONS, defaultValue: String(DEFAULT_SETTINGS.autoConvertAppendLimit) },
      },
      {
        name: t("settingDefaultImageAlign"),
        desc: t("settingDefaultImageAlignDesc"),
        control: { type: "dropdown", key: "defaultImageAlign", options: this.alignOptions(), defaultValue: DEFAULT_SETTINGS.defaultImageAlign },
      },
      {
        name: t("settingDefaultImageMaxWidth"),
        desc: t("settingDefaultImageMaxWidthDesc"),
        render: setting => this.renderDefaultImageMaxWidth(setting),
      },
      {
        name: t("settingDefaultLayoutAlign"),
        desc: t("settingDefaultLayoutAlignDesc"),
        control: { type: "dropdown", key: "defaultLayoutAlign", defaultValue: DEFAULT_SETTINGS.defaultLayoutAlign, options: this.alignOptions() },
      },
      {
        name: t("settingRefLanguage"),
        desc: t("settingRefLanguageDesc"),
        control: { type: "dropdown", key: "refLanguage", defaultValue: DEFAULT_SETTINGS.refLanguage, options: this.refLanguageOptions() },
      },
      {
        name: t("settingAltCaptions"),
        desc: t("settingAltCaptionsDesc"),
        control: { type: "toggle", key: "altCaptions", defaultValue: DEFAULT_SETTINGS.altCaptions },
      },
      {
        name: t("settingCursorHighlight"),
        desc: t("settingCursorHighlightDesc"),
        control: { type: "toggle", key: "keepLayoutHighlight", defaultValue: DEFAULT_SETTINGS.keepLayoutHighlight },
      },
      {
        name: t("settingReadingHighlight"),
        desc: t("settingReadingHighlightDesc"),
        control: { type: "toggle", key: "showReadingLayoutHighlight", defaultValue: DEFAULT_SETTINGS.showReadingLayoutHighlight },
      },
      {
        name: t("settingLayoutBorderColor"),
        desc: t("settingLayoutBorderColorDesc"),
        render: (setting) => this.renderLayoutBorderColor(setting),
      },
      {
        name: t("settingMediaLayoutSidePadding"),
        desc: t("settingMediaLayoutSidePaddingDesc"),
        control: {
          type: "slider", key: "mediaLayoutSidePadding", defaultValue: DEFAULT_SETTINGS.mediaLayoutSidePadding,
          min: 0, max: MAX_MEDIA_LAYOUT_SIDE_PADDING, step: 1, displayFormat: (value) => `${value} px`,
        },
      },
      {
        name: t("settingOpenGuide"),
        desc: t("settingOpenGuideDesc"),
        render: (setting) => {
          setting.addButton((button) => button
            .setButtonText(t("settingOpenGuideBtn"))
            .onClick(() => this.openGuide()));
        },
      },
    ];
  }

  override getControlValue(key: string): unknown {
    if (key === "autoConvertAppendLimit") return String(this.host.settings.autoConvertAppendLimit);
    if (key === "uiLanguage") {
      return this.host.settings.uiLanguage;
    }
    if (key === "autoConvert" || key === "autoConvertAppend" || key === "defaultImageAlign" || key === "defaultImageMaxWidth") {
      return this.host.settings[key];
    }
    if (key === "defaultLayoutAlign" || key === "keepLayoutHighlight" || key === "showReadingLayoutHighlight"
      || key === "mediaLayoutSidePadding" || key === "altCaptions") return this.host.settings[key];
    return key === "refLanguage" ? this.host.settings.refLanguage : undefined;
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === "uiLanguage") {
      const language = UI_LANGUAGES.find((candidate) => candidate === value);
      if (language) {
        this.host.settings.uiLanguage = language;
        await this.host.saveSettings();
        const tab = this as unknown as Record<string, (() => void) | undefined>;
        tab.update?.();
        tab.display?.();
      }
      return;
    }
    if (key === "autoConvertAppendLimit") {
      const limit = APPEND_LIMITS.find(n => String(n) === value || n === value);
      if (limit === undefined || limit === this.host.settings.autoConvertAppendLimit) return;
      this.host.settings.autoConvertAppendLimit = limit;
      await this.host.saveSettings();
      return;
    }
    if (key === "defaultImageMaxWidth") {
      const width = normalizeDefaultImageMaxWidth(value);
      if (width === null && value !== null && !(typeof value === "string" && value.trim() === "")) return;
      if (this.host.settings.defaultImageMaxWidth === width) return;
      this.host.settings.defaultImageMaxWidth = width;
      await this.host.saveSettings();
    }
    if ((key === "defaultImageAlign" || key === "defaultLayoutAlign") && isAlign(value)) {
      this.host.settings[key] = value;
      await this.host.saveSettings();
      return;
    }
    if (key === "mediaLayoutSidePadding" && typeof value === "number" && Number.isFinite(value)) {
      this.host.settings.mediaLayoutSidePadding = readMediaLayoutSidePadding(value);
      await this.host.saveSettings();
      return;
    }
    if ((key === "autoConvert" || key === "autoConvertAppend" || key === "keepLayoutHighlight" || key === "showReadingLayoutHighlight" || key === "altCaptions") && typeof value === "boolean") {
      this.host.settings[key] = value;
      await this.host.saveSettings();
    }
    const language = REF_LANGUAGES.find((candidate) => candidate === value);
    if (key === "refLanguage" && language) {
      this.host.settings.refLanguage = language;
      await this.host.saveSettings();
    }
  }

  private uiLanguageOptions(): Record<UiLanguageSetting, string> {
    return { auto: t("uiLanguageAuto"), zh: "简体中文", en: "English" };
  }

  private refLanguageOptions(): Record<RefLanguageSetting, string> {
    return { auto: t("refLanguageAuto"), zh: "中文 (图 1)", en: "English (Figure 1)" };
  }

  private alignOptions(): Record<Align, string> {
    return { left: t("alignLeft"), center: t("alignCenter"), right: t("alignRight") };
  }

  private renderDefaultImageMaxWidth(setting: Setting): void {
    setting.addText(text => {
      const saved = () => String(this.host.settings.defaultImageMaxWidth ?? "");
      text.inputEl.inputMode = "numeric";
      text.setPlaceholder(t("noLimit")).setValue(saved()).onChange(async value => {
        const input = value.trim();
        const px = Number(input);
        if (!input || (/^\d+$/.test(input) && px >= MIN_IMAGE_MAX_WIDTH && px <= MAX_IMAGE_MAX_WIDTH)) {
          await this.setControlValue("defaultImageMaxWidth", input);
        }
      });
      const finish = () => {
        void this.setControlValue("defaultImageMaxWidth", text.getValue());
        text.setValue(saved());
      };
      text.inputEl.addEventListener("blur", finish);
      text.inputEl.addEventListener("change", finish);
    });
  }

  private renderLayoutBorderColor(setting: Setting): void {
    const body = this.app.workspace.containerEl.ownerDocument.body;
    const accent = () => {
      const style = body.win.getComputedStyle(body);
      return {
        h: parseFloat(style.getPropertyValue("--accent-h")),
        s: parseFloat(style.getPropertyValue("--accent-s")),
        l: parseFloat(style.getPropertyValue("--accent-l")),
      };
    };
    setting.addColorPicker((picker) => {
      let updatingPicker = false;
      const resetPicker = () => {
        updatingPicker = true;
        picker.setValueHsl(accent());
        updatingPicker = false;
      };
      if (this.host.settings.layoutBorderColor) picker.setValue(this.host.settings.layoutBorderColor);
      else resetPicker();
      setting.addButton((button) => {
        button.setButtonText(t("settingLayoutBorderColorReset"))
          .setDisabled(this.host.settings.layoutBorderColor === null)
          .onClick(async () => {
            this.host.settings.layoutBorderColor = null;
            resetPicker();
            button.setDisabled(true);
            await this.host.saveSettings();
          });
        picker.onChange(async (value) => {
          if (updatingPicker) return;
          this.host.settings.layoutBorderColor = value;
          button.setDisabled(false);
          await this.host.saveSettings();
        });
      });
    });
  }

  /** Render the settings tab. */
  display(): void {
    this.containerEl.empty();

    new Setting(this.containerEl)
      .setName(t("settingUiLanguage"))
      .setDesc(t("settingUiLanguageDesc"))
      .addDropdown((dropdown) => dropdown
        .addOptions(this.uiLanguageOptions())
        .setValue(this.host.settings.uiLanguage)
        .onChange(async (value) => {
          await this.setControlValue("uiLanguage", value);
        }));

    new Setting(this.containerEl)
      .setName(t("settingAutoConvert"))
      .setDesc(t("settingAutoConvertDesc"))
      .addToggle((toggle) => toggle
        .setValue(this.host.settings.autoConvert)
        .onChange(async (value) => {
          this.host.settings.autoConvert = value;
          await this.host.saveSettings();
        }));

    new Setting(this.containerEl)
      .setName(t("settingAutoConvertAppend")).setDesc(t("settingAutoConvertAppendDesc"))
      .addToggle(toggle => toggle.setValue(this.host.settings.autoConvertAppend)
        .onChange(value => this.setControlValue("autoConvertAppend", value)));

    new Setting(this.containerEl)
      .setName(t("settingAutoConvertAppendLimit")).setDesc(t("settingAutoConvertAppendLimitDesc"))
      .addDropdown(dropdown => dropdown.addOptions(APPEND_LIMIT_OPTIONS).setValue(String(this.host.settings.autoConvertAppendLimit))
        .onChange(value => this.setControlValue("autoConvertAppendLimit", value)));

    new Setting(this.containerEl)
      .setName(t("settingDefaultImageAlign")).setDesc(t("settingDefaultImageAlignDesc"))
      .addDropdown(dropdown => dropdown.addOptions(this.alignOptions()).setValue(this.host.settings.defaultImageAlign)
        .onChange(value => this.setControlValue("defaultImageAlign", value)));

    this.renderDefaultImageMaxWidth(new Setting(this.containerEl)
      .setName(t("settingDefaultImageMaxWidth")).setDesc(t("settingDefaultImageMaxWidthDesc")));

    new Setting(this.containerEl)
      .setName(t("settingDefaultLayoutAlign"))
      .setDesc(t("settingDefaultLayoutAlignDesc"))
      .addDropdown((dropdown) => dropdown
        .addOptions(this.alignOptions())
        .setValue(this.host.settings.defaultLayoutAlign)
        .onChange(async (value) => { await this.setControlValue("defaultLayoutAlign", value); }));

    new Setting(this.containerEl)
      .setName(t("settingRefLanguage"))
      .setDesc(t("settingRefLanguageDesc"))
      .addDropdown((dropdown) => dropdown
        .addOptions(this.refLanguageOptions())
        .setValue(this.host.settings.refLanguage)
        .onChange(async (value) => {
          await this.setControlValue("refLanguage", value);
        }));

    new Setting(this.containerEl)
      .setName(t("settingAltCaptions"))
      .setDesc(t("settingAltCaptionsDesc"))
      .addToggle((toggle) => toggle
        .setValue(this.host.settings.altCaptions)
        .onChange(async (value) => { await this.setControlValue("altCaptions", value); }));

    new Setting(this.containerEl)
      .setName(t("settingCursorHighlight"))
      .setDesc(t("settingCursorHighlightDesc"))
      .addToggle((toggle) => toggle
        .setValue(this.host.settings.keepLayoutHighlight)
        .onChange(async (value) => { await this.setControlValue("keepLayoutHighlight", value); }));

    new Setting(this.containerEl)
      .setName(t("settingReadingHighlight"))
      .setDesc(t("settingReadingHighlightDesc"))
      .addToggle((toggle) => toggle
        .setValue(this.host.settings.showReadingLayoutHighlight)
        .onChange(async (value) => { await this.setControlValue("showReadingLayoutHighlight", value); }));

    this.renderLayoutBorderColor(new Setting(this.containerEl)
      .setName(t("settingLayoutBorderColor"))
      .setDesc(t("settingLayoutBorderColorDesc")));

    new Setting(this.containerEl)
      .setName(t("settingMediaLayoutSidePadding"))
      .setDesc(t("settingMediaLayoutSidePaddingDesc"))
      .addSlider((slider) => slider
        .setLimits(0, MAX_MEDIA_LAYOUT_SIDE_PADDING, 1)
        .setValue(this.host.settings.mediaLayoutSidePadding)
        .onChange(async (value) => { await this.setControlValue("mediaLayoutSidePadding", value); }));

    new Setting(this.containerEl)
      .setName(t("settingOpenGuide"))
      .setDesc(t("settingOpenGuideDesc"))
      .addButton((button) => button
        .setButtonText(t("settingOpenGuideBtn"))
        .onClick(() => this.openGuide()));
  }
}
