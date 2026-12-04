import chinese from "../../docs/releases/2.0.0.zh-CN.md";
import english from "../../docs/releases/2.0.0.en.md";
import exportPreview from "../../docs/releases/2.0.0-export-preview.png";

export const RELEASE_NOTES_TEXT = { zh: chinese, en: english };
export const RELEASE_NOTES_IMAGE = {
  markdown: /!\[([^\]]*)\]\(\.\/2\.0\.0-export-preview\.png\)/,
  src: `data:image/png;base64,${exportPreview}`,
};
