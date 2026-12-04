import type { V2Embed } from "../format/v2.ts";
import { parseWebFrame } from "../format/webEmbed.ts";
import { isolateMediaControls } from "./mediaControls.ts";
import { t } from "./messages.ts";

export interface WebFrameRenderOptions {
  /** Override `loading="lazy"` with `"eager"` so static PNG capture loads offscreen frames immediately. */
  eager?: boolean;
  /** When false, skip interactive pointer shielding (used in non-editable static exports). */
  interactive?: boolean;
}

export interface WebLinkRenderOptions {
  /** Render as a clean clickable card (used in PDF / offline static export) instead of an inline toolbar link. */
  card?: boolean;
}

function webCardMeta(embed: V2Embed): { title: string; domain: string } {
  const alt = embed.alt.trim();
  let host = "";
  try {
    host = new URL(embed.target).hostname.replace(/^www\./i, "");
  } catch {
    host = "";
  }
  const title = alt || host || embed.target;
  if (host && host !== title) {
    return { title, domain: host };
  }
  const displayUrl = embed.target.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  return { title, domain: displayUrl !== title ? displayUrl : "" };
}

/** Raw HTML is never installed. Keep native frame permissions, with layout-owned dimensions. */
export function renderWebFrame(container: HTMLElement, embed: V2Embed, options?: WebFrameRenderOptions): void {
  const parsed = parseWebFrame(embed.raw);
  if (!parsed) return;
  const attr: Record<string, string> = {
    title: embed.alt || t("webEmbed"),
    sandbox: "allow-forms allow-presentation allow-same-origin allow-scripts allow-modals",
    ...parsed.attributes,
  };
  if (options?.eager) {
    attr.loading = "eager";
  }
  const frame = container.createEl("iframe", { attr });
  if (options?.interactive !== false) {
    isolateMediaControls(frame);
  }
}

export function renderWebLink(container: HTMLElement, embed: V2Embed, options?: WebLinkRenderOptions): void {
  if (!options?.card) {
    container.createEl("a", {
      cls: "vml-web-link",
      text: embed.alt || embed.target,
      attr: { href: embed.target, target: "_blank", rel: "noopener noreferrer" },
    });
    return;
  }

  const meta = webCardMeta(embed);
  const card = container.createEl("a", {
    cls: "vml-web-card",
    attr: { href: embed.target, target: "_blank", rel: "noopener noreferrer" },
  });
  const header = card.createDiv({ cls: "vml-web-card__header" });
  header.createSpan({ cls: "vml-web-card__title", text: meta.title });
  header.createSpan({ cls: "vml-web-card__arrow", text: "↗", attr: { "aria-hidden": "true" } });
  if (meta.domain) {
    card.createDiv({ cls: "vml-web-card__meta", text: meta.domain });
  }
}
