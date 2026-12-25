import { Notice, moment } from "obsidian";

import type { V2Block } from "../format/v2.ts";

// UI text follows Obsidian's language: Chinese for zh locales, English otherwise.
const MESSAGES = {
  webEmbed: { zh: "网页嵌入", en: "Web embed" },
  webEmbedActions: { zh: "网页嵌入：点击打开菜单，拖动加入布局", en: "Web embed: click for menu, drag into a layout" },
  webLayoutActions: { zh: "网页组件：拖动调整位置，点击或右键打开菜单移出布局", en: "Web component: drag to move, click or right-click for the menu to move out of the layout" },
  resizeWebHeight: { zh: "调整网页高度（双击重置）", en: "Resize web height (double-click to reset)" },
  resetWebHeight: { zh: "重置独立网页高度", en: "Reset independent web height" },
  resizeCalloutImage: { zh: "拖动调整图片大小", en: "Drag to resize the image" },
  insertColumnBreak: { zh: "插入分栏标记", en: "Insert column break" },
  manualColumnsDesc: { zh: "栏数由正文中的 +++ 分栏标记决定；移除标记后恢复自动分栏。", en: "The +++ markers set the column count. Remove them to restore automatic columns." },
  columnBreakUnavailable: { zh: "请在文字布局块的正文位置插入分栏标记，最多四栏。", en: "Insert a column break in a text layout's body, up to four columns." },
  textColumnsOverflow: { zh: "手动分栏超过四栏，已按自动分栏显示，原文保留。", en: "More than four manual columns: automatic layout is shown and the source is preserved." },
  releaseNotesCommand: { zh: "查看更新说明", en: "View release notes" },
  releaseNotesTitle: { zh: "{version} 更新说明", en: "What's new in {version}" },
  releaseNotesAgain: { zh: "以后可从命令面板的「查看更新说明」重新打开。本版本仅自动显示一次。", en: "Open View release notes from the command palette to read this again. It appears automatically once per version." },
  releaseNotesClose: { zh: "知道了", en: "Got it" },
  guideTitle: { zh: "Adjustable Media 功能介绍", en: "Adjustable Media overview" },
  guideCommandName: { zh: "功能示例", en: "Feature examples" },
  guideSubtitle: {
    zh: "为 Obsidian 带来无侵入、所见即所得的 Markdown 多媒体与文本自由排版能力。",
    en: "Non-destructive, what-you-see-is-what-you-get media and text layouts for Obsidian.",
  },
  guideLanguage: { zh: "语言", en: "Language" },
  guideCreate: { zh: "在库中创建使用指南", en: "Create guide in vault" },
  agentGuideCreate: { zh: "创建 Agent 使用指南", en: "Create agent guide" },
  agentGuideName: { zh: "Adjustable Media Agent 指南", en: "Adjustable Media Agent Guide" },
  agentGuideCreated: { zh: "Agent 使用指南已创建并打开。", en: "Agent guide created and opened." },
  agentGuideFailed: { zh: "Agent 使用指南创建失败，请重试。", en: "Failed to create agent guide. Please try again." },
  manualColumnExampleCreate: { zh: "在库中创建手动分栏样例", en: "Create manual column examples in vault" },
  manualColumnExampleName: { zh: "手动文字分栏使用样例", en: "Manual column examples" },
  manualColumnExampleCreated: { zh: "手动分栏样例已创建并打开。", en: "Manual column examples created and opened." },
  manualColumnExampleFailed: { zh: "手动分栏样例创建失败，请重试。", en: "Failed to create manual column examples. Please try again." },
  mermaidExampleCreate: { zh: "在库中创建 Mermaid 示例", en: "Create Mermaid examples in vault" },
  mermaidExampleName: { zh: "Mermaid 示例", en: "Mermaid examples" },
  mermaidExampleCreated: { zh: "Mermaid 示例已创建并打开。", en: "Mermaid examples created and opened." },
  mermaidExampleFailed: { zh: "Mermaid 示例创建失败，请重试。", en: "Failed to create Mermaid examples. Please try again." },
  exampleFolderName: { zh: "Adjustable Media 指南", en: "Adjustable Media guide" },
  settingUiLanguage: { zh: "界面语言", en: "Interface language" },
  settingUiLanguageDesc: {
    zh: "设置插件界面与菜单的显示语言；选择「跟随 Obsidian」将自动匹配应用语言。",
    en: "Display language for plugin menus, settings, and notices; \"Follow Obsidian\" matches your application locale.",
  },
  uiLanguageAuto: { zh: "跟随 Obsidian", en: "Follow Obsidian" },
  settingOpenGuide: { zh: "功能介绍", en: "Feature overview" },
  settingOpenGuideDesc: { zh: "重新查看插件的核心排版能力与快速上手指南。", en: "Reopen the feature overview and quick start guide." },
  settingOpenGuideBtn: { zh: "打开指南", en: "Open overview" },
  guideCreating: { zh: "正在创建…", en: "Creating…" },
  guideCreated: { zh: "使用指南已创建并打开。", en: "User guide created and opened." },
  guideFailed: { zh: "使用指南创建失败，请重试。", en: "Failed to create user guide. Please try again." },
  guideStart: { zh: "开始使用", en: "Get started" },
  guideFeaturesTitle: { zh: "核心排版功能", en: "Key features" },
  guideFeatureSideBySideTitle: { zh: "多图自由并排", en: "Side-by-side media" },
  guideFeatureSideBySideDesc: {
    zh: "多图或视频同排展示，拖动分割线改比例（双击按原比例还原），支持单项与整组图注。",
    en: "Place multiple images or videos in one row. Drag dividers for widths (double-click to reset) and add item or layout captions.",
  },
  guideFeatureTextBesideTitle: { zh: "图文优雅混排", en: "Text beside media" },
  guideFeatureTextBesideDesc: {
    zh: "在图片旁并排放置文字分析，实时预览中点击即可就地编辑，支持靠上、居中或靠底对齐。",
    en: "Place explanatory text directly next to figures. Click to edit in place in Live Preview, with top, middle, or bottom vertical alignment.",
  },
  guideFeatureWrapTitle: { zh: "图文环绕与浮动", en: "Float & text wrap" },
  guideFeatureWrapDesc: {
    zh: "图片或边栏文字卡片可设为左/右浮动，正文自动环绕流动，支持错开首几行（skip）与横向摆位。",
    en: "Float images or text boxes left/right with wrapping prose, line skips, and horizontal positioning for narrow blocks.",
  },
  guideFeatureColumnsTitle: { zh: "多栏流式与手动分栏", en: "Multi-column text" },
  guideFeatureColumnsDesc: {
    zh: "纯文本块支持 2~4 栏自动分栏与 +++ 手动精准分栏，自定义栏间距与两端对齐。",
    en: "Flow text through 2 to 4 automatic columns or manual +++ breaks with customizable gaps and alignment.",
  },
  guideFeatureCrossrefTitle: { zh: "学术编号与跳转", en: "Smart cross-references" },
  guideFeatureCrossrefDesc: {
    zh: "支持图注（{#fig:...}）、表注（{#tbl:...}）与公式（\\label{eq:...}）自动编号，正文一键引用跳转。",
    en: "Automatic numbering for figures, tables, and equations with clickable cross-references (@fig, @tbl, @eq) compatible with Pandoc.",
  },
  guideFeatureMediaTitle: { zh: "丰富媒体与场景", en: "Rich media & surfaces" },
  guideFeatureMediaDesc: {
    zh: "支持 Mermaid 图表、Excalidraw、PDF++ 选区、网页嵌入、表格包装，以及 Callout 图片缩放与 Canvas 卡片。",
    en: "Supports Mermaid, Excalidraw, PDF++ crops, web embeds, table wrapping, callout image resizing, and canvas cards.",
  },
  guideQuickStartTitle: { zh: "快速上手方式", en: "Quick start" },
  guideQuickStep1Title: { zh: "创建排版", en: "Create layout" },
  guideQuickStep1Desc: {
    zh: "选中文本或图片行，右键选择「把选中的内容包成布局块」，或使用快捷命令即可创建排版。",
    en: "Select media or text lines, right-click and choose \"Wrap selection in a layout\", or run the command palette action.",
  },
  guideQuickStep2Title: { zh: "交互调整", en: "Adjust interactively" },
  guideQuickStep2Desc: {
    zh: "在「实时预览」模式下，直接鼠标拖拽间隙改宽度、拖拽底边改高度、拖动手柄移动整块，所见即所得。",
    en: "In Live Preview mode, adjust layouts directly by dragging gaps, edges, and handles with your mouse—true WYSIWYG.",
  },
  guideQuickStep3Title: { zh: "安全纯净", en: "Safe & clean" },
  guideQuickStep3Desc: {
    zh: "所有排版配置保存在 HTML 注释中，底层仍为纯标准 Markdown，即使停用插件也绝不破坏笔记内容。",
    en: "All layout configurations are stored in HTML comments. The underlying content remains 100% standard Markdown with zero data lock-in.",
  },
  unreadableSettings: {
    zh: "布局块设置无法读取，已按默认值显示；修好之前不能在这里调整布局块。",
    en: "Layout settings could not be read, so defaults are shown. Layout editing is off until they are fixed.",
  },
  missingMedia: {
    zh: "找不到：{target}",
    en: "Not found: {target}",
  },
  mermaidDiagram: { zh: "Mermaid 图表", en: "Mermaid diagram" },
  excalidrawUnavailable: { zh: "请启用 Excalidraw 插件以显示此绘图。", en: "Enable the Excalidraw plugin to display this drawing." },
  excalidrawFailed: { zh: "Excalidraw 绘图预览失败，可双击打开原图。", en: "Excalidraw preview failed. Double-click to open the drawing." },
  pdfPlusUnavailable: { zh: "请启用 PDF++ 插件以显示此 PDF 区域，可双击打开 PDF。", en: "Enable the PDF++ plugin to display this PDF region. Double-click to open the PDF." },
  editSource: {
    zh: "编辑源码",
    en: "Edit source",
  },
  editCaption: {
    zh: "编辑图注…",
    en: "Edit caption…",
  },
  editBlockCaption: {
    zh: "编辑整组图注…",
    en: "Edit layout caption…",
  },
  alignLeft: {
    zh: "左对齐",
    en: "Align left",
  },
  alignCenter: {
    zh: "居中",
    en: "Align center",
  },
  alignRight: {
    zh: "右对齐",
    en: "Align right",
  },
  deleteImageEmbed: { zh: "删除图片嵌入（保留原文件）", en: "Remove image embed (keep file)" },
  moveOutAbove: { zh: "移到布局块上方", en: "Move above layout" },
  moveOutBelow: { zh: "移到布局块下方", en: "Move below layout" },
  moveOut: {
    zh: "移出布局块",
    en: "Move out of layout",
  },
  copyImage: {
    zh: "复制图片",
    en: "Copy image",
  },
  copyEmbed: {
    zh: "复制嵌入",
    en: "Copy embed",
  },
  copiedImage: {
    zh: "已复制图片。",
    en: "Image copied.",
  },
  copiedEmbed: {
    zh: "已复制嵌入。",
    en: "Embed copied.",
  },
  copyImageFailed: {
    zh: "复制图片失败。",
    en: "Could not copy image.",
  },
  wrapNone: {
    zh: "不环绕文字",
    en: "No text wrap",
  },
  wrapLeft: {
    zh: "图片靠左，文字环绕",
    en: "Float left, wrap text",
  },
  wrapRight: {
    zh: "图片靠右，文字环绕",
    en: "Float right, wrap text",
  },
  textWrapLeft: {
    zh: "文字块靠左，正文环绕",
    en: "Float text box left, wrap text",
  },
  textWrapRight: {
    zh: "文字块靠右，正文环绕",
    en: "Float text box right, wrap text",
  },
  textLayout: {
    zh: "文字设置…",
    en: "Text settings…",
  },
  textLayoutTitle: {
    zh: "文字设置",
    en: "Text settings",
  },
  textColumns: {
    zh: "分栏数",
    en: "Columns",
  },
  textColumnGap: {
    zh: "栏间距（em）",
    en: "Space between columns (em)",
  },
  textJustify: {
    zh: "文字对齐",
    en: "Text alignment",
  },
  justifyLeft: {
    zh: "左对齐",
    en: "Left",
  },
  justifyCenter: {
    zh: "居中",
    en: "Center",
  },
  justifyRight: {
    zh: "右对齐",
    en: "Right",
  },
  justifyBoth: {
    zh: "两端对齐",
    en: "Justify",
  },
  textSize: {
    zh: "字号（相对正文）",
    en: "Text size (relative to the note)",
  },
  blockPlace: {
    zh: "布局块位置（不环绕时）",
    en: "Layout position (when not floating)",
  },
  placeFree: {
    zh: "自由位置",
    en: "Free position",
  },
  placeDefault: {
    zh: "使用默认布局块对齐",
    en: "Use default layout alignment",
  },
  placeLeft: {
    zh: "布局块靠左",
    en: "Layout on the left",
  },
  placeCenter: {
    zh: "布局块居中",
    en: "Layout in the middle",
  },
  placeRight: {
    zh: "布局块靠右",
    en: "Layout on the right",
  },
  unwrapText: {
    zh: "取消文字块，保留文字",
    en: "Remove text box, keep its text",
  },
  moveLayout: {
    zh: "拖动以移动布局块",
    en: "Drag to move the layout",
  },
  moveHere: {
    zh: "移到这里",
    en: "Move here",
  },
  swapTextMedia: {
    zh: "交换图文位置",
    en: "Swap media and text",
  },
  detachText: {
    zh: "拆出独立文字块",
    en: "Detach text to block",
  },
  detachTextLeft: {
    zh: "拆出左侧文字块",
    en: "Detach left text",
  },
  detachTextRight: {
    zh: "拆出右侧文字块",
    en: "Detach right text",
  },
  detachTextHere: {
    zh: "拆出文字块到这里",
    en: "Detach text here",
  },
  mergeLeft: {
    zh: "合并到左侧",
    en: "Merge to left",
  },
  mergeRight: {
    zh: "合并到右侧",
    en: "Merge to right",
  },
  cannotMergeTextMedia: {
    zh: "当前文字块与媒体块无法直接合并（可能包含分栏、冲突设置或独立媒体行）。",
    en: "Cannot merge this text block with media because it uses multiple columns, conflicting settings, or standalone media lines.",
  },
  dropSkip: {
    zh: "下移 {lines} 行",
    en: "{lines} lines down",
  },
  addTextLeft: {
    zh: "在左侧添加文字",
    en: "Add text on the left",
  },
  addTextRight: {
    zh: "在右侧添加文字",
    en: "Add text on the right",
  },
  textTop: {
    zh: "文字顶端对齐",
    en: "Text at the top",
  },
  textCenter: {
    zh: "文字垂直居中",
    en: "Text in the middle",
  },
  textBottom: {
    zh: "文字底端对齐",
    en: "Text at the bottom",
  },
  textDone: { zh: "完成", en: "Done" },
  textDiscardDraft: { zh: "放弃草稿", en: "Discard draft" },
  textDiscardDraftDesc: {
    zh: "仅放弃未保存的无效草稿；已写入的内容可通过撤销恢复。",
    en: "Discard only the unsaved invalid draft. Use undo to restore text already saved.",
  },
  textFinishComposition: {
    zh: "请先选定或取消输入法候选词，再完成编辑。",
    en: "Confirm or cancel the input method candidate before finishing editing.",
  },
  textUnsavedEsc: {
    zh: "这段文字还不能写回笔记（框是红的）。改好它，或者再按一次 Esc 放弃这些修改。",
    en: "This text cannot go into the note yet (the frame is red). Fix it, or press Esc again to give up these changes.",
  },
  textKeptOpen: {
    zh: "文字栏有不能写回的修改，编辑框保持打开：回到框里改好它，或者在框里按两次 Esc 放弃。",
    en: "The text column has changes that cannot be saved, so its editor stays open: go back to fix them, or press Esc twice in it to give them up.",
  },
  textDraftSaved: {
    zh: "文字栏有不能写回的草稿，已暂存：只要这一栏在别处没被改动，下次点开它时会恢复（重启 Obsidian 后不保留）。",
    en: "The text column's draft could not be saved, so it was kept: it comes back the next time you edit that column, unless the column was changed elsewhere (not kept after Obsidian restarts).",
  },
  textDraftNotKept: {
    zh: "文字栏有不能写回的草稿，但无法确定它属于哪个块（例如笔记里有内容完全相同的块），所以没有暂存。",
    en: "The text column's draft could not be saved, and there is no telling which block it belongs to (the note may have identical blocks), so it was not kept.",
  },
  textDraftAmbiguous: {
    zh: "有一份未保存的草稿可能属于这一栏，但笔记里有内容完全相同的块，不自动恢复；只剩一个这样的块时再点开它就会恢复。",
    en: "An unsaved draft may belong to this column, but the note has identical blocks, so it is not restored; it comes back once only one such block is left.",
  },
  textDraftRestored: {
    zh: "已恢复这一栏之前未保存的草稿。",
    en: "Restored this column's unsaved draft.",
  },
  textNotSaved: {
    zh: "这样写会改变布局块本身（例如只有图片的一行、代码围栏、布局注释，或者清空了文字块），暂不保存。",
    en: "This would change the layout block itself (a line of media embeds only, a code fence, a layout comment, or an emptied text box), so it is not saved.",
  },
  linkSuggestEmpty: {
    zh: "未找到匹配结果",
    en: "No match found",
  },
  linkSuggestHeadingKey: {
    zh: "输入 #",
    en: "Type #",
  },
  linkSuggestHeading: {
    zh: "链接到标题",
    en: "to link a heading",
  },
  linkSuggestDisplayKey: {
    zh: "输入 |",
    en: "Type |",
  },
  linkSuggestDisplay: {
    zh: "指定显示的文本",
    en: "to change the display text",
  },
  writeNotFound: {
    zh: "布局块已在别处被改动，这次修改没有写入，请重试。",
    en: "The layout changed elsewhere, so this change was not saved. Please try again.",
  },
  writeAmbiguous: {
    zh: "笔记里有完全相同的布局块，无法确定要改哪一个，这次修改没有写入。",
    en: "The note has identical layout blocks and it is unclear which one to change, so this change was not saved.",
  },
  writeFailed: { zh: "笔记写入失败，请重试。", en: "The note could not be saved. Please try again." },
  writeOverlap: {
    zh: "同一个布局块被同时修改了两次，这次修改没有写入。",
    en: "The same layout block was changed twice at once, so this change was not saved.",
  },
  fileMissing: {
    zh: "找不到这篇笔记，修改没有写入。",
    en: "The note could not be found, so the change was not saved.",
  },
  captionTitle: {
    zh: "图注",
    en: "Caption",
  },
  blockCaptionTitle: {
    zh: "整组图注",
    en: "Layout caption",
  },
  captionPlaceholder: {
    zh: "输入图注…（Ctrl+Enter 保存）",
    en: "Type a caption… (Ctrl+Enter to save)",
  },
  captionAltPlaceholder: {
    zh: "留空则显示图片描述：{text}",
    en: "Leave empty to show the alt text: {text}",
  },
  captionAlignLeft: {
    zh: "居左",
    en: "Left",
  },
  captionAlignCenter: {
    zh: "居中",
    en: "Center",
  },
  captionSize: {
    zh: "图注字号",
    en: "Caption size",
  },
  captionSizeDefault: {
    zh: "默认（100%）",
    en: "Default (100%)",
  },
  save: {
    zh: "保存",
    en: "Save",
  },
  cancel: {
    zh: "取消",
    en: "Cancel",
  },
  close: {
    zh: "关闭",
    en: "Close",
  },
  dragHandle: {
    zh: "拖动以调整位置",
    en: "Drag to move",
  },
  resizeRow: {
    zh: "拖动调整行高",
    en: "Drag to resize the row height",
  },
  resizeColumn: {
    zh: "拖动调整列宽，双击恢复按图片比例分配",
    en: "Drag to resize the columns, double-click to share by aspect ratio",
  },
  resizeWidth: {
    zh: "拖动调整宽度",
    en: "Drag to resize the width",
  },
  resizeBlockWidth: {
    zh: "拖动调整布局块的宽度",
    en: "Drag to resize the layout's width",
  },
  resizeBlockHeight: {
    zh: "拖动按比例调整所有行的高度",
    en: "Drag to scale the height of every row",
  },
  resizeBlock: {
    zh: "拖动等比缩放布局块",
    en: "Drag to scale the layout",
  },
  wrapInLayout: {
    zh: "包成布局块",
    en: "Wrap in a layout",
  },
  settingAutoConvert: {
    zh: "自动转换拖入或粘贴的图片、视频",
    en: "Convert dropped and pasted media",
  },
  settingAutoConvertDesc: {
    zh: "自动将拖入或粘贴的图片、视频包成布局块。单独粘贴整行图片嵌入也会转换，混有正文时保持原样。默认追加到紧邻上方可合并的布局。",
    en: "Wrap dropped or pasted media, including pasted lines containing only image embeds. Mixed text stays unchanged. Media joins the layout above when possible.",
  },
  settingAutoConvertAppend: {
    zh: "追加连续插入的单张图片",
    en: "Append consecutive single images",
  },
  settingAutoConvertAppendDesc: {
    zh: "开启自动转换后，关闭此选项可让每次粘贴或拖入的单张图片独立成块。多张图片或视频仍可追加到上方布局。",
    en: "With automatic conversion on, turn this off to give each single image you paste or drop its own layout. Groups of images and videos can still join the layout above.",
  },
  settingAutoConvertAppendLimit: {
    zh: "连续追加时每行图片上限",
    en: "Maximum images per row when appending",
  },
  settingAutoConvertAppendLimitDesc: {
    zh: "逐张粘贴或拖入图片时，达到上限后在同一布局块内另起一行。每行可选 1～8 张，默认 4 张。已有行和批量插入不受影响。",
    en: "When you paste or drop one image at a time, start a new row in the same layout after this many images. Choose 1–8 images per row (default 4). Existing rows and batch inserts stay unchanged.",
  },
  settingDefaultImageAlign: {
    zh: "默认单图对齐",
    en: "Default single-image alignment",
  },
  settingDefaultImageAlignDesc: {
    zh: "手动包装单张图片时使用此对齐方式。开启自动转换后，也用于拖入或粘贴单张图片新建的布局。",
    en: "Align new single-image layouts when wrapping manually or, with automatic conversion on, when dropping or pasting an image.",
  },
  settingDefaultImageMaxWidth: {
    zh: "默认单图最大宽度",
    en: "Default single-image maximum width",
  },
  settingDefaultImageMaxWidthDesc: {
    zh: "手动包装单张图片，或开启自动转换后拖入、粘贴单张图片新建布局时生效。范围为 50～4000 像素，留空表示不限制。嵌入自带的宽度优先。",
    en: "Limit new single-image layouts when wrapping manually or, with automatic conversion on, when dropping or pasting an image. Enter 50–4000 pixels or leave blank for no limit. An embed’s own width takes precedence.",
  },
  noLimit: { zh: "不限制", en: "No limit" },
  resetImageSize: { zh: "恢复嵌入尺寸", en: "Reset embed size" },
  settingRefLanguage: {
    zh: "图表编号的语言",
    en: "Language of figure and table numbers",
  },
  settingCursorHighlight: {
    zh: "保持布局块边框高亮",
    en: "Keep layout borders highlighted",
  },
  settingCursorHighlightDesc: {
    zh: "默认关闭。悬停在布局块上，或编辑其源码和文字栏时显示高亮。开启后，实时预览中的布局块边框持续高亮。",
    en: "Off by default. Layout borders highlight on hover or while editing their source or text columns. Turn this on to keep the borders highlighted in live preview.",
  },
  settingDefaultLayoutAlign: {
    zh: "默认布局块对齐",
    en: "Default layout alignment",
  },
  settingDefaultLayoutAlignDesc: {
    zh: "设定未指定位置的窄布局块如何对齐。适用于没有开启文字环绕的布局块。",
    en: "Align narrow layouts that have no saved position and do not float.",
  },
  settingAltCaptions: {
    zh: "用图片描述作图注",
    en: "Use alt text as captions",
  },
  settingAltCaptionsDesc: {
    zh: "布局里的图片或视频没有手动图注时，显示嵌入里写的描述：![描述](…) 的 Alt 文字或 ![[…|描述]] 的别名。尺寸参数和单纯的文件名不显示；只在显示时读取，不写入笔记。默认关闭。",
    en: "When an image or video in a layout has no caption of its own, show the description written in its embed: the alt text of ![text](…) or the alias of ![[…|text]]. Sizes and bare file names are left out. Read when drawing only; nothing is written to the note. Off by default.",
  },
  settingReadingHighlight: {
    zh: "阅读模式显示布局块边框",
    en: "Show layout borders in reading view",
  },
  settingReadingHighlightDesc: {
    zh: "开启后，阅读模式中的布局块会显示描边与光晕。默认关闭。",
    en: "Show an outline and glow around layout blocks in reading view. Off by default.",
  },
  settingLayoutBorderColor: {
    zh: "布局块边框颜色",
    en: "Layout border color",
  },
  settingLayoutBorderColorDesc: {
    zh: "设置实时预览和阅读模式中布局块的描边与光晕颜色。默认跟随 Obsidian 的强调色。",
    en: "Set the outline and glow color for layout blocks in live preview and reading view. Defaults to Obsidian’s accent color.",
  },
  settingLayoutBorderColorReset: {
    zh: "使用强调色",
    en: "Use accent color",
  },
  settingMediaLayoutSidePadding: {
    zh: "媒体布局外框侧边留白",
    en: "Media layout side padding",
  },
  settingMediaLayoutSidePaddingDesc: {
    zh: "调节纯媒体布局高亮边框向左右两侧伸出的距离。0 px 使用原始边框位置。",
    en: "Extend the highlight on each side of a media-only layout. Set to 0 px for the original border position.",
  },
  settingRefLanguageDesc: {
    zh: "图注、表注和引用（@fig:名字、@tbl:名字、@eq:名字）显示成“图 1”还是“Figure 1”。改动后重新打开笔记生效。",
    en: "Whether captions and references (@fig:name, @tbl:name, @eq:name) read \u201cFigure 1\u201d or \u201c图 1\u201d. Takes effect when a note is opened again.",
  },
  refLanguageAuto: {
    zh: "跟随 Obsidian",
    en: "Same as Obsidian",
  },
  cmdWrap: {
    zh: "把选中的内容包成布局块",
    en: "Wrap selection in a layout",
  },
  cmdMerge: {
    zh: "与下一个布局块合并",
    en: "Merge with the next layout",
  },
  cmdUnwrap: {
    zh: "移除当前布局块的注释",
    en: "Remove the layout comments here",
  },
  cmdRemoveAll: {
    zh: "移除所有笔记中的布局块注释…",
    en: "Remove layout comments from all notes…",
  },
  cmdExportPng: {
    zh: "导出为 PNG",
    en: "Export as PNG",
  },
  cmdPreviewPrint: {
    zh: "预览纸面排版",
    en: "Preview print layout",
  },
  menuExportPreview: {
    zh: "导出预览…",
    en: "Export preview…",
  },
  menuExportSelectionPng: {
    zh: "将选区导出为 PNG…",
    en: "Export selection as PNG…",
  },
  printPreviewTitle: {
    zh: "纸面排版预览：{title}",
    en: "Print layout preview: {title}",
  },
  exportPreviewTitle: {
    zh: "导出预览：{title}",
    en: "Export preview: {title}",
  },
  exportPreviewTitleSelection: {
    zh: "导出预览：{title}（选区）",
    en: "Export preview: {title} (selection)",
  },
  exportPreviewTabPdf: {
    zh: "PDF",
    en: "PDF",
  },
  exportPreviewTabPng: {
    zh: "PNG",
    en: "PNG",
  },
  exportPreviewActionPdf: {
    zh: "打开 Obsidian 的 PDF 导出…",
    en: "Open Obsidian PDF export…",
  },
  exportPreviewActionPng: {
    zh: "导出 PNG",
    en: "Export PNG",
  },
  exportPreviewPdfHandoffFailed: {
    zh: "未能打开 Obsidian 的 PDF 导出窗口，请从笔记菜单手动导出。",
    en: "Could not open Obsidian's PDF export dialog. Use the note menu instead.",
  },
  exportPreviewPdfMatchHint: {
    zh: "请在下一窗口选择相同设置：{paper} · {orientation} · {margin} · {scale}",
    en: "Choose the same settings next: {paper} · {orientation} · {margin} · {scale}",
  },
  exportPreviewPngRendering: {
    zh: "正在渲染 PNG 预览…",
    en: "Rendering PNG preview…",
  },
  exportPreviewPngFailed: {
    zh: "PNG 预览渲染失败，请重试。",
    en: "Could not render PNG preview. Please try again.",
  },
  exportPreviewPngGuideLabel: {
    zh: "第 {part} 张",
    en: "Part {part}",
  },
  exportPreviewPngSelectionPrefix: {
    zh: "仅选区",
    en: "Selection",
  },
  exportPreviewPngSummarySingle: {
    zh: "预计 {width} × {height} px",
    en: "Est. {width} × {height} px",
  },
  exportPreviewPngSummaryParts: {
    zh: "预计 {width} × {height} px · {count} 张",
    en: "Est. {width} × {height} px · {count} parts",
  },
  exportPreviewPngClampedHint: {
    zh: "受当前窗口宽度限制，实际按 {width} px 排版",
    en: "Clamped to current window width ({width} px)",
  },
  exportPreviewDestShortDialog: {
    zh: "选择保存位置…",
    en: "Save dialog…",
  },
  exportPreviewDestShortVault: {
    zh: "库内附件目录",
    en: "Vault folder",
  },
  printPreviewPaper: {
    zh: "纸张",
    en: "Paper",
  },
  printPreviewPaperA3: {
    zh: "A3",
    en: "A3",
  },
  printPreviewPaperA4: {
    zh: "A4",
    en: "A4",
  },
  printPreviewPaperA5: {
    zh: "A5",
    en: "A5",
  },
  printPreviewPaperLegal: {
    zh: "Legal",
    en: "Legal",
  },
  printPreviewPaperLetter: {
    zh: "Letter",
    en: "Letter",
  },
  printPreviewPaperTabloid: {
    zh: "Tabloid",
    en: "Tabloid",
  },
  printPreviewOrientation: {
    zh: "方向",
    en: "Orientation",
  },
  printPreviewPortrait: {
    zh: "纵向",
    en: "Portrait",
  },
  printPreviewLandscape: {
    zh: "横向",
    en: "Landscape",
  },
  printPreviewMargin: {
    zh: "页边距",
    en: "Margins",
  },
  printPreviewMarginDefault: {
    zh: "默认",
    en: "Default",
  },
  printPreviewMarginSmall: {
    zh: "小",
    en: "Minimum",
  },
  printPreviewMarginNone: {
    zh: "无",
    en: "None",
  },
  printPreviewScale: {
    zh: "缩放",
    en: "Scale",
  },
  printPreviewGuideLabel: {
    zh: "约第 {page} 页",
    en: "~ Page {page}",
  },
  printPreviewRendering: {
    zh: "正在按目标纸宽渲染…",
    en: "Rendering at target print width…",
  },
  printPreviewEmpty: {
    zh: "当前笔记没有可预览的正文内容。",
    en: "Nothing to preview in the current note.",
  },
  printPreviewFailed: {
    zh: "纸面预览渲染失败，请重试。",
    en: "Could not render print preview. Please try again.",
  },
  printPreviewDowngradesLabel: {
    zh: "纸面降级：",
    en: "Print downgrades:",
  },
  printPreviewUnfloatedCount: {
    zh: "{count} 处浮动转顺流",
    en: "{count} unfloated",
  },
  printPreviewStackedCount: {
    zh: "{count} 处分栏转堆叠",
    en: "{count} stacked",
  },
  printPreviewJumpUnfloated: {
    zh: "浮动 #{index}",
    en: "Unfloated #{index}",
  },
  printPreviewJumpStacked: {
    zh: "堆叠 #{index}",
    en: "Stacked #{index}",
  },
  printPreviewJumpTitle: {
    zh: "定位并高亮该降级布局块",
    en: "Scroll to and highlight this downgraded layout block",
  },
  exportPngPreparing: {
    zh: "正在渲染页面准备导出 PNG…",
    en: "Rendering note for PNG export…",
  },
  exportPngCapturing: {
    zh: "正在截取 PNG（{current}/{total}）…",
    en: "Capturing PNG ({current}/{total})…",
  },
  exportPngSaving: {
    zh: "正在保存 PNG…",
    en: "Saving PNG…",
  },
  exportPngBusy: {
    zh: "已有 PNG 导出正在进行，请等待完成或取消后再试。",
    en: "A PNG export is already in progress. Wait for it to finish or cancel it first.",
  },
  exportPngEmpty: {
    zh: "当前笔记没有可导出的内容。",
    en: "Nothing to export in the current note.",
  },
  exportPngEmptySelection: {
    zh: "当前选区没有可导出的内容。",
    en: "The current selection has nothing to export.",
  },
  exportPngSaved: {
    zh: "已导出 PNG：{path}",
    en: "Exported PNG: {path}",
  },
  exportPngSavedParts: {
    zh: "已导出 {count} 张 PNG：{first} … {last}",
    en: "Exported {count} PNG files: {first} … {last}",
  },
  exportPngCanceled: {
    zh: "已取消 PNG 导出。",
    en: "PNG export canceled.",
  },
  exportPngPartialCanceledOne: {
    zh: "已取消 PNG 导出；取消前已保存 1 张：{path}",
    en: "PNG export canceled. Saved 1 file before canceling: {path}",
  },
  exportPngPartialCanceledMany: {
    zh: "已取消 PNG 导出；取消前已保存 {count} 张：{first} … {last}",
    en: "PNG export canceled. Saved {count} files before canceling: {first} … {last}",
  },
  exportPngFailed: {
    zh: "PNG 导出失败，请重试。",
    en: "PNG export failed. Please try again.",
  },
  exportPngPartialFailedOne: {
    zh: "PNG 导出未完成；失败前已保存 1 张：{path}",
    en: "PNG export failed before finishing. Saved 1 file: {path}",
  },
  exportPngPartialFailedMany: {
    zh: "PNG 导出未完成；失败前已保存 {count} 张：{first} … {last}",
    en: "PNG export failed before finishing. Saved {count} files: {first} … {last}",
  },
  exportPngDesktopOnly: {
    zh: "导出为 PNG 仅支持桌面版 Obsidian。",
    en: "Export as PNG is only available on desktop.",
  },
  exportPngWidth: {
    zh: "排版宽度",
    en: "Width",
  },
  exportPngPadding: {
    zh: "留白",
    en: "Padding",
  },
  exportPngPadding0: {
    zh: "0 px",
    en: "0 px",
  },
  exportPngPadding16: {
    zh: "16 px",
    en: "16 px",
  },
  exportPngPadding32: {
    zh: "32 px（默认）",
    en: "32 px (default)",
  },
  exportPngPadding48: {
    zh: "48 px",
    en: "48 px",
  },
  exportPngDestination: {
    zh: "保存位置",
    en: "Save location",
  },
  exportPngDialogTitle: {
    zh: "导出为 PNG",
    en: "Export as PNG",
  },
  exportPngDialogUnavailable: {
    zh: "无法打开系统保存对话框，请改选保存到库内附件目录。",
    en: "Could not open the system save dialog. Try saving to the vault attachment folder instead.",
  },
  wrapNothing: {
    zh: "选中的内容不能包成布局块：它已经在布局块里，含有代码、公式或注释，文字夹在两行图片之间，或者从缩进的行开始、只有缩进的图片行（它们属于列表或缩进代码）。",
    en: "The selection cannot be wrapped: it is already in a layout, holds code, math or comments, has text between two rows of media, or starts on an indented line or holds only indented media lines (part of a list or indented code).",
  },
  mergeNothing: {
    zh: "光标所在的布局块后面没有紧挨着的布局块，或者其中一个块不能编辑、已是图文并排块、同为纯文字块，或者两个块的设置不兼容。",
    en: "There is no layout block right after this one, one of the two cannot be edited or already has text beside its media, both are text-only blocks, or their settings are incompatible.",
  },
  unwrapNothing: {
    zh: "光标不在布局块里。",
    en: "The cursor is not in a layout block.",
  },
  removeAllTitle: {
    zh: "移除布局块注释",
    en: "Remove layout comments",
  },
  removeAllSummary: {
    zh: "将移除 {files} 篇笔记中 {blocks} 个布局块的注释，图片和视频嵌入保持不变。",
    en: "This removes the comments of {blocks} layout blocks in {files} notes. The embeds stay as they are.",
  },
  removeAllNone: {
    zh: "没有找到布局块。",
    en: "No layout blocks found.",
  },
  removeAllConfirm: {
    zh: "移除",
    en: "Remove",
  },
  removeAllDone: {
    zh: "已移除 {files} 篇笔记中 {blocks} 个布局块的注释。",
    en: "Removed the comments of {blocks} layout blocks in {files} notes.",
  },
  removeAllFailed: {
    zh: "有 {count} 篇笔记没有改动，因为它们在预览之后发生了变化。",
    en: "{count} notes were left unchanged because they changed after the preview.",
  },
} as const;

export type MessageKey = keyof typeof MESSAGES;

export type UiLanguageSetting = "auto" | "en" | "zh";
let uiLanguageSetting: () => UiLanguageSetting = () => "auto";

export function setUiLanguage(provider: () => UiLanguageSetting): void {
  uiLanguageSetting = provider;
}

function detectObsidianLanguage(): "zh" | "en" {
  // Obsidian configures moment with the app's locale, available long before getLanguage().
  // getLanguage() itself cannot be used here: it requires 1.8.7 while minAppVersion is 1.5.0.
  try {
    const locale = typeof moment !== "undefined" && typeof moment.locale === "function" ? moment.locale() : "";
    if (locale) {
      return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
    }
  } catch {
    // ignore
  }
  try {
    const docLang = typeof document !== "undefined" ? document.documentElement?.lang : "";
    if (docLang) {
      return docLang.toLowerCase().startsWith("zh") ? "zh" : "en";
    }
  } catch {
    // ignore
  }
  return "en";
}

export function currentLanguage(explicit?: "zh" | "en"): "zh" | "en" {
  if (explicit) return explicit;
  const setting = uiLanguageSetting();
  if (setting === "zh" || setting === "en") return setting;
  return detectObsidianLanguage();
}

export function t(key: MessageKey, values: Record<string, string> = {}, lang?: "zh" | "en"): string {
  const language = currentLanguage(lang);
  return MESSAGES[key][language].replace(/\{(\w+)\}/g, (_match, name: string) => values[name] ?? "");
}

export function blockWarning(block: V2Block): string | null {
  return block.metaError === null ? null : t("unreadableSettings");
}

export function reportWriteError(error: unknown): void {
  console.error("Adjustable Media: note write failed", error);
  new Notice(t("writeFailed"));
}
