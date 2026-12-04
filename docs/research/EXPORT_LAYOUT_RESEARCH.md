# PDF 与图片导出排版研究与方案设计

> 状态：研究、实测与架构收敛完成，**Phase 1（路线 A 三端统一多图几何与 PDF 分页重构）、Phase 2（静态导出核心、合作接口与内置桌面 PNG 导出）与 Phase 3（统一只读 PDF / PNG 导出预览、桌面另存为、PNG 实时网页嵌入与 PR 审阅回归修复）均已在分支 `feat/export-and-unified-multirow` 完成实施与验证**（2026-12-03–2026-12-04）；Phase 4（Typst / LaTeX Pandoc Lua Filter）见 [Phase 4 任务记录](../plans/export-phase4-pandoc-filter.md)。本文汇总用户反馈、源码级根因定位、排版引擎设计借鉴、专用测试库（`vml-test-vault`）实测证据，以及与 Codex（`gpt-6.2-astra` / `high`）两轮架构讨论后的定型方案。

## 1. 问题背景与用户反馈

用户反馈核心现象：

1. 编写完成后，导出 PDF 或图片的效果与实时预览、阅读模式不一致，出现排版错乱。
2. 错乱集中在**左右图文排列**（左右图文栏、文字环绕、多图同行），上下排列基本不受影响。
3. 导出后**边距异常**，且**图与图之间的距离明显偏大**。
4. 无法可靠导出导致笔记难以分享给他人。

## 2. 源码级根因定位与核查

逐项对照当前实现（`1.2.0`，打印核心文件 `printView.ts` / `print.ts` 与测试库已加载的 `1.1.0` 一致）、Obsidian 1.15.1 宿主打印管线及社区主流导出插件源码（`zhouhua/obsidian-export-image`、`l1xnan/obsidian-better-export-pdf`），归纳四类根因与关键修正：

### 2.1 Export Image 与 Better Export PDF 处于相反的失效模式

- **代码位置**：`src/view/readingView.ts`（`!info` 分支转交 `renderPrintLayouts`）与 `src/view/printView.ts`（`if (!el.matches(".markdown-preview-view") || !el.closest(".print")) return;`）。
- **Export Image（离屏裸 `div` + 克隆画布）**：上游 `src/utils/makeHTML.tsx` 将 Markdown 渲染进脱离文档的裸 `div`，随后 `Target.tsx` 使用 `cloneNode(true)` 克隆进 `.export-image-root` 再由 `dom-to-image-more` 截图。当前插件直接跳过裸节点导致左右图文彻底退化；且即使放宽入口，挂在原节点上的 `load` 监听、`ResizeObserver` 也不会随 `cloneNode(true)` 进入最终画布。
- **Better Export PDF（带 `.print` 与预置锚点）**：上游 `src/render.ts` 主动构造 `.print > .markdown-preview-view`，在渲染前向 Markdown 注入块引用锚点 `<span class="blockid">` 并手工调用 `postProcess`（`getSectionInfo` 返回 `null`）。它能进入 `printView.ts`，但插件随即通过 `cachedRead(file)` 全文重建并 `el.replaceChildren(...)`，冲掉了其预先注入的锚点与结构（块内锚点尤为隐蔽）。

### 2.2 图与图间距过大：固定像素行高的「双向信箱留白」为主因

1. **核心几何失配（宽处横缝 + 窄处纵白）**：块宽（`width`/`frameWidth`）、单图宽（`rows[].width`）、列宽权重（`widths`）均为相对比例，唯有**多图行高 `rows[].height` 存储并渲染为绝对像素**（`styles.css` 中 `.vml-item__media { height: var(--vml-row-height); object-fit: contain; width: 100%; }`）。
   - **窄容器方向（行宽 $W < H_s \sum r_i + G$）**：列宽大幅缩水而盒子高度死守原 `px`，`object-fit: contain` 把图片缩在盒中，上下裂出巨型空白（实测最高占盒高 71.5%）。
   - **宽容器方向（行宽 $W > H_s \sum r_i + G$，或手动权重与画幅失配）**：`.vml-item` 通过 `flex: grow 1 0` 强行瓜分 100% 行宽，图片受限于固定行高无法横向填满槽宽，在槽内居中导致每张图左右露出大片空白——**肉眼看到的相邻图片间距远超 CSS `gap: 8px`**（实测在 A4 PDF 下扩大至 3–3.4 倍，在宽打印窗口下飙升至 8–21.7 倍），且首图左边缘内缩偏离正文左对齐。
2. **媒体等待与缓存键缺口**：
   - `printView.ts` 等待图片时，`img.complete` 同时涵盖加载失败的图片，5 秒超时与成功走同一出口，且未等待视频元数据（`loadedmetadata`）。
   - `layoutView.ts` 对视频 URL 附加 `#t=0.001` 时，`remember()` 按原 URL 存 `mediaSizes`，`applySizing()` 却按 DOM `src` 查询，存在缓存键不一致导致预填比例被清的风险。
3. **媒体样式防御**：`.vml-item__media` 未显式写 `margin: 0; padding: 0; border: 0;`，部分主题与打印片段对 `.markdown-preview-view img` 或 `@media print` 内 `p / ul / ol / li` 的样式容易干扰布局外边距（如 `Maple` 主题在 `@media print` 中给 `p`、`ul/ol` 加了 `!important` 外边距）。

### 2.3 左右图文排列在 PDF 分页中的三重病灶

1. **PDF 列表环绕退化为整块 BFC**：阅读视图通过 `readingLists.ts` 让列表项逐项避让浮动；`styles.css` 在打印规则中却把 `.vml-print-content :is(ul, ol, ...)` 整块设为 `display: flow-root`。长列表超出浮动图片底边后仍死锁在半宽窄柱，左侧留出长达半页的空白。
2. **超高浮动块与 `keepFloatsWithAnchors` 时序/锁定缺陷**：
   - `styles.css` 仅对 `.vml-layout--text-only:not(.vml-layout--wrap)` 放开 `break-inside: auto`，导致**超高浮动文字块**及其外层 `.vml-print-float` 双重锁死 `break-inside: avoid`，在页尾和下一页连续推页，直接产出 100% 空白鬼页。
   - `keepFloatsWithAnchors(content)` 当前执行在 `await Promise.all(tasks)` 与等待图片完成**之前**；且 `keepWithNext` 仅保护浮动**之前**的标题/浮动，未绑定浮动与其后关联正文，也未在普通图文块前保护前导标题。
3. **超长左右图文栏（Flexbox）分页崩坏与窄栏溢出**：
   - `.vml-layout` 统一锁死 `break-inside: avoid`：接近或超过一页的图文栏先在当前页留下大段纯白（并造成前导标题孤悬），到下一页仍装不下时被 Chromium 强行切分 Flex，次页出现左半全空、右半续排的撕裂版面。
   - 纸面缩窄后，文字栏内长代码块、宽表格与公式容易溢出或挤压相邻栏。

### 2.4 导出边距的拆层定位

- Obsidian 1.15.1 的 `.print .markdown-preview-view` 仍保留 `padding: var(--file-margins)`（`var(--size-4-3) var(--size-4-4)`），外部还叠加 Electron 纸张边距与缩放。
- `.vml-layout` 横向边框与 padding 均为 0，其 `border: 1.5px solid transparent; padding: 2px 0; margin: 0.75em 0;` 影响的是**纵向**外边距折叠节奏；横向视觉边距偏移主要来自版心宽、`frameWidth`、媒体栏 `width`、每道 `1.5em` 栏缝以及图片在槽内的居中空白（如单图在 48% 媒体栏中默认居中导致图文间出现宽阔空白）。
- `printView.ts` 用单个 `.vml-print-content` 替换原有逐块 `DIV` 包裹结构，改变了直接子选择器与纵向折叠语义；原生打印虽本身隐藏 `.metadata-container`，但第三方开启属性导出的路径会受 `replaceChildren` 影响。

---

## 3. 排版引擎借鉴与核心原则

借鉴 LaTeX（`\linewidth` / `minipage` / `figure` / `wrapfig`）、Typst（上下文测量与多遍收敛）、Paged.js / CSS Fragmentation 以及 Obsidian 生态导出器的工程实践，确立四层职责分离公理：

> **解析器决定这段内容属于谁，布局模型决定作者想怎么排，最终容器决定实际能排多宽，分页策略决定哪里可以拆。**

据此提炼四条核心设计原则：

1. **以 `\linewidth`（当前 `.vml-row` 内容宽）为几何基准，三端统一规则（路线 A）**：不改写用户保存的 V2/V3 像素值，在**实时预览、阅读视图、静态导出三端**统一使用静态比例盒——默认多图行按当前宽度自动等比铺满（不再死卡 220px），手动调过高度/列宽的行窄处压低高度去纵白、宽处三端一起收紧组宽，消除屏幕与导出之间的体验反差。
2. **在 Markdown 仍然可得时接入导出，不做匿名 DOM 猜谜**：实测与源码双重证明，Obsidian 渲染管线在后处理器前已剥离注释，匿名裸 `div` 在选区场景存在信息论不可解的歧义。
3. **先定什么可拆，再测什么值得保整**：遵循“短块才保整、长块优先顺流”的默认策略，避免对任意高度的布局块一刀切 `break-inside: avoid`。
4. **同步升级屏幕拖动手势合同**：因为三端统一启用自适应比例盒，实时预览的行高、列宽、外框底边/底角手柄同步改为**从实际绘制尺寸起拖**，拖动预览与写回共用同一套纯几何函数，保证首次拖动连续无跳变、取消零写入、一步原生撤销。

---

## 4. 测试库实测记录（`vml-test-vault`）

### 4.1 实验环境与完整性校验

- **宿主环境**：Obsidian 1.15.1，专用测试库 `vml-test-vault`（已加载插件 `1.1.0`，默认主题、`baseFontSize: 24`、计算正文字号 `18px`、`textFontFamily: SimSun`、`readableLineLength: false`）。
- **零改写保证**：全部实验结束后，库内全部已有 Markdown 笔记与 `.obsidian/app.json` 均通过 SHA-256 哈希核对确认零改动，临时压力测试笔记已删除。

### 4.2 实验一：离屏渲染与 DOM Comment 保留验证（否决“原地 Comment 替换”）

- 通过 `app.embedRegistry.embedByExtension.md` 模拟无 `.print` / 无 `sectionInfo` 的 `MarkdownRenderer.render` 路径，并在原生 `printToPdf` 隐藏窗口内使用 `MutationObserver` 捕获 `printView.ts` 运行前的原始 DOM。
- **实测结果**：
  1. 无 `.print` 的离屏渲染路径中，`Luna 多图排版测试.md` 与 `text-test.md` 的 `.vml-layout` 数量均为 **`0`**，复现第三方导出图片布局失效。
  2. `TreeWalker(NodeFilter.SHOW_COMMENT)` 在离屏渲染 DOM 及原生打印 `postProcess` 运行前 DOM 中捕获的 `vml` 注释节点均为 **`0`**（宿主 Markdown/DOMPurify 管线已剥离注释；且原生打印与 Better Export PDF 包装节点遍历 `fragment.children`，本身不包含顶层 Comment）。
  3. 原生打印在 `printView.ts` 执行前的顶层子元素为逐块 `DIV` / `HR`，执行后被整体替换为单个 `DIV.vml-print-content`。
- **结论**：**彻底排除“依赖 DOM Comment 节点原地替换”架构**。

### 4.3 实验二：多图行双向信箱留白量化数据

导出 A4（默认边距、缩放 100%）并用 PyMuPDF 测量图像实体 bbox，同时在屏幕阅读视图（`613.4px`）与打印窗口（`949.8px`）采集 DOM 盒模型：

| 样本与行设置 | 测量环境（行宽） | CSS `gap` | 实测现象与量化数据 |
| --- | --- | --- | --- |
| `Luna` 第 2 组三图（`height:200, widths:[1,1,1]`） | 阅读视图（`613.4px`） | `8px` | 首张宽图（2500×717）盒高 `200px` 仅绘 `57.1px`，**上下留白 `142.9px`（占 71.5%）**；另两张各露 `94.5px` |
| 压力测试两张 16:9 横图（`height:360`） | A4 原生 PDF | `8px` | 近半个盒高为上下留白；下方两行块因总高超 `720px` + `avoid` 整块被踢至第 2 页 |
| `wrap-test.md` 未设 `widths` 双图（`height:220`） | A4 原生 PDF / 打印窗（`949.8px`） | `8px` | A4 PDF 实测图间视觉间距 **`26.9px`（3.4×）**且首图左边缘内缩；`949.8px` 宽下飙升至 **`173.3px`（21.7×）** |
| `Luna` 第 1 组三图（`height:220, widths:[1.35,0.75,1]`） | A4 原生 PDF / 打印窗（`949.8px`） | `8px` | A4 PDF 实测视觉图距 **`24.0px` / `22.9px`（3×）**；`949.8px` 宽下达 `66.8px` / **`99.7px`（12.5×）** |
| `text-test.md` 图文栏内双图（`height:212, widths:[0.72,1.28]`） | 打印窗（媒体栏 `456.8px`） | `8px` | 视觉图距扩大至 **`66.8px`（8.3×）** |
| `Luna` 第 2 节单图图文并排（`width:0.48`） | A4 原生 PDF | 栏缝 `1.5em` | 窄原图在 48% 媒体栏中默认居中，右侧空出额外大片空白，拉开与右栏文字的视觉距离 |

### 4.4 实验三：左右图文、列表环绕与空白页实锤复现

1. **左环绕旁超长列表退化（压力测试场景 2）**：
   - `wrap-test.md` 中列表在阅读视图为 `display: block`（`hasRvList: true`），打印窗口中变为 `display: flow-root`（`hasRvList: false`）。
   - 压力测试「左环绕方图 + 14 项列表」A4 PDF 视觉复核：图片在第 3 项已结束，但第 4–12 项整截列表继续死锁在右半窄条、左半页整块空白，直至跨页后第 13–14 项才恢复通栏。
2. **超高浮动文字块触发 100% 空白鬼页（`wrap-multi.pdf`）**：
   - `wrap-multi.md` 导出 13 页 A4 PDF，**第 10 页 100% 空白（`items: 0`）**。
   - 精确归因：`wrap-multi.md` 第 136 行是 65 行 C++ 代码的靠左浮动文字块（`type:"text", wrap:"left", width:0.469, skip:1`），紧接第 9 页的靠右浮动竖图。由于 `styles.css` 仅对 `:not(.vml-layout--wrap)` 放开 `break-inside: auto`，该块与其外层 `.vml-print-float` 双重锁死 `break-inside: avoid`：第 9 页放不下推至第 10 页，第 10 页仍超出一页再次推页，导致第 10 页彻底空白，第 11 页才强行切分在左半宽。
3. **超长左右图文栏触发标题孤悬 + 75% 空白页 + 次页左半空洞（压力测试场景 3）**：
   - 「左竖图 + 12 段超长右栏文字」A4 PDF 视觉复核：第 4 页顶部标题孤悬、下方约 75% 纯白；第 5 页装不下被迫切分 Flex，第 6 页左半页全空、右半页续排最后 4 段。
4. **短正文与 `skip` 错行失配**：`Luna` 第 3 节右环绕文字卡片（`skip: 1`）在 A4 大字号下正文仅 2 行，卡片主体错落到正文下方偏右位置。

---

## 5. Codex（`gpt-6.2-astra` / `high`）两轮架构交流与共识定型

通过 Codex CLI（`0.171.0-alpha.13.2`，模型 `gpt-6.2-astra`，`model_reasoning_effort="high"`，只读沙箱）完成两轮深度架构评审（第一轮：全量源码核查与架构诊断；第二轮：注入测试库实测数据，收敛纯 CSS 多图公式、第三方兼容边界与分页降级规则）。关键修正与最终定型结论如下：

### 5.1 决策一：三端统一静态比例框模型（路线 A：纯 CSS、零容器查询、可无损克隆）

结合用户最终拍板的**路线 A（编辑、阅读、导出三端统一规则）**，针对已取得可靠自然比例 $r_i$ 的纯媒体多图行，设行内容宽为 $W$，图间距为 $g$，总间隙 $G = (n - 1) g$，作者保存行高为 $H_s$（未设时为 `null`），自然比例和 $R = \sum r_i$：

1. **修正 Flex 分配总和 `< 1` 的隐蔽反例**：
   - 若直接用自然比例 $r_i$ 作 `flex-grow`（如两张超窄长截图 $r_1 = 0.3, r_2 = 0.4$，总和仅 $0.7 < 1$），按 Flexbox 规范各项只会领走 70% 的可用宽度。
   - **修正**：Flex 使用的 `--vml-grow` 归一化为平均值为 1（总和为 $n$）：默认行取 $n r_i / R$，手动权重行取 $n p_i$（其中 $\sum p_i = 1$），并显式保留 `flex-basis: 0px` 与 `min-inline-size: 0`。
2. **用代数等价变换消除 CSS Container Queries（`cqi`）依赖，三端共用一套比例框**：
   - 手动权重行最大有效高度在有保存高度 $H_s$ 时为 $H = \min(H_s, (W - G) k)$（未保存高度时为 $(W - G) k$），其中静态常数 $k = \max_i(p_i / r_i)$。
   - 因为 Flex 已为第 $i$ 格算出宽度 $w_i = p_i (W - G)$，目标高度可等价改写为：
     $$H = \min\!\left(H_s,\; \frac{w_i}{p_i / k}\right)$$
   - 因此**无需 `container-type: inline-size` 与 `100cqi`**，只需给多图行内第 $i$ 格的独立媒体框 `.vml-media-frame` 设置：
     - **默认未设 `height` 且未设 `widths` 的多图行**：框比例 `--vml-frame-ratio` = $r_i$，不设组宽与行高死限（不再死卡 `220px`），按当前容器宽度自动等比铺满，全部图片自然等高、零信箱白边、图距严格等于 `8px`（打印分页态仅加柔和单页高度兜底防裁切）。
     - **手动设过 `height` 的默认多图行**：框比例 `--vml-frame-ratio` = $r_i$，整行组宽上限 `--vml-group-max` = $H_s R + G$，框高上限 `--vml-frame-max-height` = $H_s$；窄处自动压低去纵白，宽处三端一起收紧组宽并按逻辑起始边对齐。
     - **手动设过 `widths` 的多图行**：框比例 `--vml-frame-ratio` = $p_i / k$；若保存了 `height`，整行组宽上限 `--vml-group-max` = $H_s / k + G$、框高上限 $H_s$（宽处三端一起收紧组宽并精确保留列宽分隔比，彻底消除 `Luna` 第 1 组 `99.7px` 横向大缝）；若未保存 `height`，则按当前宽度铺满、零整行冗余纵白。
   - 同步升级实时预览拖动手势合同：
     - **行高底边手柄**：`pointerdown` 从当前 `.vml-media-frame` 实际绘制高度起拖，拖动中经同一纯几何函数更新 `--vml-frame-max-height` 与 `--vml-group-max`，取消零写入、松手一步撤销。
     - **列宽分隔线手柄**：从实测槽宽起拖，拖动中经同一纯几何函数同步刷新 `--vml-grow`、`--vml-frame-ratio` 与 `--vml-group-max`，拖动预览与松手结果零跳变。
     - **外框底边 / 底角缩放手柄**：`scaleRows` 接收每行多图行实际绘制高度，避免未存 `height` 或窄屏已压缩的行从 `220px`/保存值起算导致首帧跳变。
   - 示意统一 CSS（所有变量写在行与项自身上，随 `cloneNode(true)` 100% 保留）：
     ```css
     .vml-row--proportioned {
       inline-size: 100%;
       max-inline-size: var(--vml-group-max, none);
     }
     .vml-row--proportioned > .vml-item {
       flex: var(--vml-grow, 1) 1 0px;
       min-inline-size: 0;
     }
     .vml-row--proportioned .vml-media-frame {
       position: relative;
       box-sizing: border-box;
       inline-size: 100%;
       aspect-ratio: var(--vml-frame-ratio);
       max-block-size: var(--vml-frame-max-height, none);
       padding: 0;
       border: 0;
     }
     .vml-row--proportioned .vml-media-frame > .vml-item__media {
       position: absolute;
       inset: 0;
       display: block;
       inline-size: 100%;
       block-size: 100%;
       height: 100%;
       width: 100%;
       margin: 0;
       padding: 0;
       border: 0;
       object-fit: contain;
     }
     ```
3. **混合媒体与图注边界**：
   - 图注置于 `.vml-media-frame` 之外作为后续兄弟节点，避免长图注撑高媒体框。
   - 普通图片、Mermaid（最终 SVG `viewBox`）、Excalidraw（导出尺寸）、PDF 裁剪（有效矩形与旋转修正）可共用比例框；网页链接、缺失/失败图、无首帧视频按行降级为内容排高，不污染整行比例计算。
   - 单图行继续走 `rows[].width` → 嵌入原生宽 → 自然宽（行宽封顶，`height: auto`），保留 `offset`/`align` 意图；极高单图在纸面模式下再按可用高度等比封顶。
   - 同步修复 `layoutView.ts` 视频 `#t=0.001` 缓存键不一致以及 `printView.ts` 等待媒体时的失败/超时/视频元数据缺口。

### 5.2 决策二：导出入口边界与内置轻量 PNG 分享方案

- **为何明确放弃“黑盒接管匿名裸 `div`”**：除了 Comment 已被剥离外，存在硬性信息论反例——同一篇笔记中两次使用相同图片序列（如 `A`、`B`）但不同 `widths`（`[1, 2]` vs `[2, 1]`）时，选区渲染进匿名裸 `div` 后的 DOM 完全一致，全局 `MutationObserver` 或重读全文均无法消歧。
- **清晰划分四类导出出口职责**：

| 导出通道 | 架构职责与边界 |
| --- | --- |
| **Obsidian 原生 PDF** | 保留窄范围全文打印适配器，复用静态导出管线；仅含 Callout 图片宽度的笔记直接走 `applyCalloutImageWidths` 而不重画全文；等待目标打印窗口字体（`doc.fonts.ready`）与全部媒体就绪后再定稿布局。 |
| **Better Export PDF** | 明确适配：在保留或迁移其预置标题、`.blockid`（含块前、块后、块内三类锚点）与目录链接目标的前提下渲染布局，避免重读磁盘全文冲掉锚点。 |
| **合作第三方导出器** | 暴露轻量合作接口：接收精确源快照、可选源范围、`sourcePath`、已挂载定宽容器与输出模式（`continuous` / `paged`），返回可等待的就绪 Promise 与清理句柄。 |
| **不合作的外部插件（如现版 Export Image）** | 不安装全局 `MutationObserver`、不劫持 `MarkdownRenderer.render` 匿名调用；对由本插件画好的 DOM 确保静态变量可被 `cloneNode(true)` 完整带走。 |
| **内置桌面命令「导出为 PNG」** | 填补分享刚需：有选区导出选区（完整块渲染布局、半块按普通 Markdown 保留、编号可沿用全文上下文），无选区导出当前笔记。本插件同时掌控**源快照、排版宽度与截图时机**；桌面端基于 Electron `capturePage()`（超长内容采用分片或有上限拼接并核对接缝），移动端继续加载共用布局核心不受影响。 |

### 5.3 决策三：分页策略重设计——“先定什么可拆，再测什么值得保整”

反对把单一固定像素（如 `> 480px`）当作所有块通用的“能否放进一页”判据（同高度的照片与代码可拆分性完全不同，且打印窗口宽度往往大于实际纸面版心导致测量偏矮）。改用**先执行顺序修正，再按内容性质三级分类**：

1. **修正 `printView.ts` 管线执行顺序（最高优先级代码缺陷）**：
   - 当前 `keepFloatsWithAnchors(content)` 执行在 `await Promise.all(tasks)` 与等待图片完成之前。
   - 正确管线顺序：**① 渲染正文与全部布局 → ② 等待所有异步 Markdown、Mermaid/Excalidraw/PDF、图片/视频及目标窗口字体就绪 → ③ 写入静态比例盒变量 → ④ 分类并降级超长块/超高浮动 → ⑤ 应用相邻浮动列表包装（静默复用 `readingLists` 的 `li` 拆分逻辑并移除对应列表的整表 `flow-root`） → ⑥ 最终生成浮动组边界与前导标题 `break-after: avoid-page` 绑定。**
2. **三级分页与降级规则**：

| 对象类别 | 识别判据 | 分页与输出策略 |
| --- | --- | --- |
| **本身可分段的重内容** | 浮动文字块含长代码块（如 `pre` 物理行数给出强下界，65 行直接命中）、长表格或长列表；左右图文栏侧栏文字量大且与媒体高度严重失衡（疑似长块在无纸高参数时可按一宽一窄两个参考版心测算取较不利值）。 | **超高浮动**：同时撤除根 `float/clear`/宽度、移除零宽 `skip` 垫片、解除 slot 与块两层 `avoid`，并重算邻块有效 `skip` 与前导 `keep-with-next`，回归通栏普通流。<br>**超长图文栏**：不把并行 Flex 丢给浏览器硬切，在导出副本按源顺序（左文 → 媒体 → 右文）顺流排版，标题跟随首单元，图与图注绑定；代码块允许软换行，宽表/公式获得全宽。 |
| **明确很短的构图** | 短图文栏、短图注、短浮动（初始校准预算约 10–12 个目标正文行高以内，且环绕旁有足够连续正文、非大 `skip` 或无伴随正文的孤立浮动）。 | 保留左右 Flex 或浮动环绕；短图文栏与短浮动应用 `break-inside: avoid-page`；紧邻前导标题加 `break-after: avoid-page`；短浮动若需与首段共进退，可将“浮动 + 首段”包进共同 BFC 容器，余下长文自由分页。 |
| **中间地带或未知纸参** | 无法确认纸高/边距，或不同参考宽度测量跨过阈值。 | 普通多行图块**放开整块 `avoid`，允许行间分页**，仅锁单行与对应图注；普通文字块允许段间分页；高风险侧栏优先顺流。 |

---

## 6. 分阶段实施路线与成品验收判据

### 实施路线

| 阶段 | 交付内容 | 进入下一阶段的门槛 |
| --- | --- | --- |
| **Phase 1：三端统一多图几何 + 导出核心重构（路线 A）** | 编辑/阅读/导出三端统一启用纯 CSS 静态比例盒（默认行自动铺满不再死卡 220px，手动行窄压高、宽收组宽、`grow` 归一化）；实时预览高度/列宽/外框底边底角手柄从实际绘制尺寸起拖；重排 `printView.ts` 就绪顺序；落地三级分页降级、浮动旁列表逐项绕排与前导标题绑定；修复媒体等待与视频缓存键；适配 Better Export PDF 锚点保留。 | 四大成品判据 + 屏幕拖动手感回归全部通过，单测与 `npm run check` 全绿，默认主题核验通过。 |
| **Phase 2：内置桌面「导出为 PNG」+ 合作接口** | 提供桌面端“导出选区 / 当前笔记为 PNG”命令（复用同一静态连续画布，无分页撕裂），同步开放轻量合作接口供 Better Export PDF / Export Image 等按需对接。 | 全文、完整块选区、半块选区与同图不同权重块均能产出与阅读一致的高清 PNG，无截断、重影或编号错乱。 |
| **Phase 3：纸面宽度参考预览（按需）** | 提供一键对齐目标纸宽与打印字体的预览模式，复用相同多图几何与长栏降级规则，让用户在导出前预见窄栏与降级效果。 | 预览宽度与导出版心一致，不引入额外写入或破坏屏幕编辑体验。 |
| **Phase 4：学术排版生态（远期可选）** | 提供独立 Pandoc Lua Filter 将 V2/V3 布局与既有 `pandoc-crossref` 语法投影到 Typst（`#grid`/`#figure`）或 LaTeX（`minipage`/`subfigure`），不在核心插件中引入重型排版运行时。 | 明确覆盖公式、图注、交叉引用与 V3 媒体的可接受映射规范。 |

### Phase 1 成品级验收判据（以最终 PDF / 图像页面为准）

1. **默认多图行图距归位**：`wrap-test.md` 未设 `widths` 双图行在 A4 PDF 及宽打印窗下，相邻图片实体矩形间距回到约 `8 CSS px`，且首图左边缘与正文对齐，无双向信箱白边。
2. **手动权重行消除宽缝并保留比例**：`Luna 多图排版测试.md` 第 1 组（`widths: [1.35, 0.75, 1]`）与第 2 组（`widths: [1, 1, 1]`）保持精确列宽比例，消除 `99.7px` 横向大缝与 `142.9px` 冗余纵白，图注基线齐整。
3. **超高浮动与超长图文栏零空白页、零孤悬、零截断**：`wrap-multi.md` 的 65 行 C++ 浮动代码块在 PDF 中按顺序完整可读且**彻底消除空白鬼页**；12 段超长左右图文栏标题与首段同页、全部段落各出现一次、续页用满正文全宽。
4. **浮动旁长列表恢复通栏**：左环绕方图旁 14 项长列表在 PDF 中，从图片底边以下的第一项起立即恢复整行宽度，且有序编号、复选框与嵌套缩进完整保留。
5. **Better Export PDF 锚点保留（Phase 1）与选区导出边界（Phase 2）**：Phase 1 在全文 PDF 导出中保留布局前、布局后、布局内部（含跨块边界及大小写）的 `span.blockid` 锚点，确保目录与块引用跳转准确且不破坏正文、wikilink 或代码块语法；选区导出绝不带出全文属于 Phase 2（合作导出接口与内置桌面 PNG 导出）的验收边界。

---

## 7. Phase 1 实施与真机验证记录（2026-12-03）

分支：`feat/export-and-unified-multirow`。

### 7.1 核心实现清单

- **纯几何模块 [src/layout/rowGeometry.ts](../../src/layout/rowGeometry.ts)**：实现 `normalizeFlexGrows`（解决总和 `< 1` 时 Flexbox 不占满剩余空间的边界）、`multiRowGeometry`（计算 `frameRatios`、`groupMaxWidth`、`frameMaxHeight`，不依赖 Container Queries，可随 `cloneNode(true)` 静态带走）与 `resizeProportionedPair`（在宽屏收紧行拖动列宽时约束收紧后各列不低于 `MIN_COLUMN_WIDTH`）。
- **三端渲染与手柄对齐 [src/view/layoutView.ts](../../src/view/layoutView.ts)、[src/view/interactions.ts](../../src/view/interactions.ts)、[src/layout/model.ts](../../src/layout/model.ts)**：
  - 多图行外包 `.vml-media-frame`，已知比例后启用 `.vml-row--proportioned`；修复视频 `#t=0.001` 缓存键不一致问题，恢复 `.vml-item__pdf--unavailable` 占位盒居中与内边距。
  - `setUpHeightHandle`、`setUpColumnHandle` 与 `resizeBlock`（配合 `scaleRows` 的 `renderedRowHeights` 参数）均仅对 `.vml-row--proportioned` 行从实际绘制高度／列宽起拖（非比例网页／混排行保留原基线），补齐拖动阈值与窄屏限高下拖防误缩，并经 `applySizing` 实时预览；修复 `measureFrame` 内边距测量，避免受收紧后的首行组宽影响。
- **打印与分页管线重构 [src/markdown/print.ts](../../src/markdown/print.ts)、[src/view/printView.ts](../../src/view/printView.ts)、[src/view/readingLists.ts](../../src/view/readingLists.ts)、[styles.css](../../styles.css)**：
  - 新增仅 Callout 调宽快路径（不重建正文）；保留宿主非正文标题（`:scope > h1:not([data-heading])`）、可见 `.metadata-container` 与 Better Export PDF 注入的 `span.blockid[id]`（大小写保留、跨块重叠归入槽位、全局去重，块外仅匹配正文行尾 `^id` 语法并在无行尾标记时避开列表/引用断行）。
  - 修正管线顺序并强化容错：异步布局任务改用 `Promise.allSettled`，整段渲染包在 `try/catch` 中避免失败泄漏；图片加载与 `decode()` 共享 5 秒超时，错误视频即时收敛，字体等待无宿主窗口时即时返回并清理定时器；全部就绪并完成 `applySizing` 后，分别独立判定宽版心与 `600px` 窄参考宽（`<pre>`/`table` 折行规则提前在 `.vml-print-content` 下生效）并取更安全降级（`unfloat-flow` 后复查上游存活浮动的伴随正文再重算邻块 `effectiveWrapSkips`，并对多行媒体保留行防拆；`stack-columns` 重置 `frameWidth`/`align`/`frameOffset` 并将整块图注紧接在 `.vml-layout__media` 后、保留原媒体栏宽；`break-rows`；`keep-together`）；存活浮动旁列表经 `wrapPrintLists`（跨窗口 `getComputedStyle`、按最大编号位数缩放有序缩进、RTL 与 `li` 内边距适配）逐项拆行绕排；最后对所有浮动与非浮动布局块绑定前导标题及相邻浮动的 `break-after: avoid-page`。

### 7.2 验证结果（Windows 桌面端，Obsidian 1.15.1，测试库 `vml-test-vault`，默认主题，A4 `margin: 0`）

1. **自动化检查**：`npm run check`（`tsc -p .` + `eslint .` + `node --test`）与 `npm run build` 全通过，**671 / 671** 项单元测试通过（含新增 [tests/rowGeometry.test.ts](../../tests/rowGeometry.test.ts)、[tests/interactionsSizing.test.ts](../../tests/interactionsSizing.test.ts)、[tests/printView.test.ts](../../tests/printView.test.ts) 与扩充后的 [tests/layoutSizing.test.ts](../../tests/layoutSizing.test.ts)、[tests/viewRuntime.test.ts](../../tests/viewRuntime.test.ts)、[tests/readingLists.test.ts](../../tests/readingLists.test.ts)、[tests/print.test.ts](../../tests/print.test.ts)），`src/` 零 ESLint 错误，测试库运行期 `dev:errors` 为空。
2. **导出 PDF 实测前后对比（PyMuPDF 几何提取 + 逐页栅格目视复核）**：

| 检查项 | 改前基线 | Phase 1 实测 |
| --- | --- | --- |
| `wrap-test.md` 默认双图行视觉间距（A4 PDF / 宽打印窗） | `26.9px` / `173.3px` | **`8.0px`（`6.0pt`）** / **`8.0px`**，首图左缘与正文对齐 |
| `Luna 多图排版测试.md` 第 1 组（`widths: [1.35, 0.75, 1]`）间距 | `24.0px` / `99.7px` | **`8.0px`（`6.0pt`）**，列宽比例与图注基线完整保留 |
| `Luna 多图排版测试.md` 第 2 组（`widths: [1, 1, 1]`）间距与冗余纵白 | 冗余纵白 `142.9px`（占框高 71.5%） | 间距 **`8.0px`**，行高随宽度同比例收敛（阅读 `105.5px` / 宽打印窗 `164.9px`），无冗余纵白 |
| `wrap-multi.md` 65 行 C++ 浮动代码块 | 产生 **1 页 100% 空白鬼页** | **`blankPages: []`**，自动降级为通栏顺流并跨页完整可读 |
| 压力测试：默认无高双图行（场景 0） | 死卡 `220px`，大量水平留白 | 三端统一按容器宽度等比铺满（阅读/编辑 `302.7×302.7px`，PDF 铺满版心），间距 **`8.0px`** |
| 压力测试：宽屏 `height: 360` 两行块（场景 1） | 窄页留半框灰底且易整块推页 | 零纵横白边、间距 **`8.0px`**，第一行与第二行之间自然分页 |
| 压力测试：左环绕旁 14 项长列表（场景 2） | 第 5–14 项在图底下方仍被锁窄列 | 第 1–4 项绕排，**第 5 项起立即恢复全宽**；`wrap-test.md` 浮动旁无序、嵌套、有序与任务列表项标对齐不压图 |
| 压力测试：12 段超长左右图文栏（场景 3） | 标题孤悬或整块推页留大片空白 | 降级为顺流堆叠且保持 `38%` 原媒体栏宽，标题与图片及前 4 段同页，全篇压缩为 4 页且 **`blankPages: []`** |

3. **实时预览交互与原文守恒验证（DevTools 协议真输入）**：
   - 默认无高双图行（实际绘制高 `302.7px`）上拖 `40px`：拖动中实时缩至 `263.0px`，按 `Esc` 立即还原 `302.7px` 且源码零写入；松手提交写入 `<!-- vml {"v":2,"rows":[{"height":263}]} -->`，一步 `editor.undo()` 原样恢复。
   - `Luna` 第 1 组行高拖动（`220px -> 180px -> Esc 还原 220px`）与列宽分隔线拖动（`222.8px -> 306.9px -> Esc 还原 222.8px`）均无跳变且取消零写入。
   - 测试完成后已核对测试库全部笔记、`app.json` 与插件目录备份 SHA-256 一致，临时测试笔记已清除。

### 7.3 已知边界与未复测范围

- **未在真实第三方 Better Export PDF 插件中做端到端导出复测**：测试库未安装该第三方插件，本次已通过单元测试验证 `printPlan` 对块前／块后／块内 `.blockid` 锚点注入与去重逻辑，并在 Obsidian 测试库核验了 `metadataCache.getFileCache(file).blocks` 索引格式。
- **未做移动端真机与第三方主题（如 Maple / Blue Topaz）本轮导出复测**：桌面默认主题已验证；移动端继续共用同一纯 CSS 比例盒与渲染核心，未引入桌面专属 API。
- **Phase 2 与 Phase 3 已分别在下方第 8 节、第 9 节合入 `feat/export-and-unified-multirow` 完成实施与验证；Phase 4（Typst / LaTeX Pandoc Filter）见 [Phase 4 任务记录](../plans/export-phase4-pandoc-filter.md)**。

---

## 8. Phase 2 实施与真机验证记录（2026-12-03）

分支：`feat/export-and-unified-multirow`。

### 8.1 架构与模块拆分

- **静态导出核心与合作接口（`export-core`）**：
  - [src/export/contract.ts](../../src/export/contract.ts)：纯类型契约（`ExportPoint`、`ExportRange`、`ExportBlockAnchor`、`StaticExportMode`、`StaticExportRequest`、`StaticExportHandle`、`ExportApiV1`、`AdjustableMediaApi`），零运行时导入。
  - [src/export/sourcePlan.ts](../../src/export/sourcePlan.ts)：`planStaticExport` 与 `hasExportableContent`。始终基于完整源码扫描与解析；整篇默认剥离合法前导 YAML frontmatter，并保护非 frontmatter 起始的 `---` 分隔线不被误判为 frontmatter；选区支持端点规范化与越界钳位，完整包含的 V2/V3 块保留原始几何以消歧重复图片序列，半块选区绝不向外扩张、仅移除相交的已解析起止布局注释并保留换行；对齐选区内顶层 Callout 占位索引、保留 Phase 1 严格 `.blockid` 路由去重与进入选区时的 `leadingContext`（联动 [src/markdown/crossref.ts](../../src/markdown/crossref.ts) 与 [src/view/crossrefView.ts](../../src/view/crossrefView.ts) 的 `leadingContext` 传递）。[src/markdown/print.ts](../../src/markdown/print.ts) 的 `printPlan` 复用 `planStaticExport(..., { stripFrontmatter: false })`。
  - [src/view/staticExport.ts](../../src/view/staticExport.ts) 与 [src/view/printPagination.ts](../../src/view/printPagination.ts)：`renderStaticExport`、`createExportApi` 与 `isInsideStaticExport`。挂载单个自有 `.vml-static-content` 根节点（`continuous` 模式 `.vml-static-continuous`，`paged` 模式 `.vml-static-paged .vml-print-content`），不触碰调用方兄弟节点；单个可取消统一截止时间（默认 `15000ms`，自 Markdown 渲染起算）覆盖 Markdown、异步任务、图片与 `decode()`、视频及目标窗口字体；在双模式下应用 `applySizing`、Callout 调宽与 `wrapAdjacentPrintLists`（清理句柄在幂等 `dispose()` 中回收），仅 `paged` 模式运行 `finalizePrintPagination` 与 `applyPrintKeepWithNext`；`createExportApi` 跟踪全部存活句柄并在插件 `onunload()` 时统一释放并使后续调用返回 `AbortError`。
  - [src/view/printView.ts](../../src/view/printView.ts)、[src/view/layoutView.ts](../../src/view/layoutView.ts)、[src/view/readingLists.ts](../../src/view/readingLists.ts)、[styles.css](../../styles.css)：`printView.ts` 重构为薄适配层，保留 Callout 原地快路径、非正文 `h1:not([data-heading])`／可见 `.metadata-container`／`.blockid` 保留、`isInsideStaticExport` 重入守卫以及面向未挂载／零宽 `.print` 宿主的内部入口；`layoutView.ts` 切换为 `staticExport` 与可选 `signal`/`waitForVideoFrames`，静态导出下关闭 `<video controls>` 并硬化 `waitForDiagram` 中断清理；`styles.css` 将 `82vh` 限高与 `break-*` 严格收束到 `.vml-static-paged`，并落盘 `.vml-static-continuous` 与 `.vml-png-*` 冻结样式契约。
- **内置桌面 PNG 导出与二进制写入（`desktop-png`）**：
  - [src/desktop/pngTiles.ts](../../src/desktop/pngTiles.ts)：纯函数原生像素分片拼接规划（`MAX_PNG_PART_EDGE = 16384`、`MAX_PNG_PART_PIXELS = 16_000_000`、`DEFAULT_TILE_OVERLAP_CSS_PX = 8`），以单调映射 `P(y) = Math.round(y * scale)` 与半开切片确保任意非整数 DPI 下每行原生像素精确输出一次、零接缝零丢失。
  - [src/desktop/electronCapture.ts](../../src/desktop/electronCapture.ts) 与 [esbuild.config.mjs](../../esbuild.config.mjs)：仅在 `Platform.isDesktopApp` 下通过 `win.require?.("@electron/remote")` 延迟加载桌面截图能力（`"@electron/remote"` 列入 `external`），按 `webContents.id` 去重弹出窗并按 `getZoomFactor()` 换算内容尺寸，零静态 Electron／Node 导入。
  - [src/desktop/capturePng.ts](../../src/desktop/capturePng.ts)：渲染 `.vml-png-host` 覆盖层（仅 `setCssProps`，零 `element.style`／`innerHTML`），逐片绘制并采样裁剪区外 `.vml-png-sentinel` 实色哨兵校验（含空帧／解码失败重试、弹出窗自动回退主窗口、首片几何漂移与滚停截断拦截、滚轮／触摸锁、`Escape` 与取消按钮中断及 `finally` 完整清理）。
  - [src/commands/exportPng.ts](../../src/commands/exportPng.ts)、[src/commands/register.ts](../../src/commands/register.ts)、[main.ts](../../main.ts)、[src/layout/writeBack.ts](../../src/layout/writeBack.ts)、[src/view/messages.ts](../../src/view/messages.ts)：桌面端注册 `export-as-png`（无默认快捷键），首个 `await` 前同步冻结源码快照、选区（阅读视图忽略隐藏编辑器选区）、`cssclasses` 与 RTL 方向，挂接插件卸载 `AbortController` 与并发锁；经 `allocateExportPaths`（1.5.7+ `getAvailablePathForAttachment` 与 1.5.0–1.5.6 回退 + `adapter.exists` 大小写防冲突）与 `writeExportBinary`（自动创建缺失嵌套附件子目录后 `vault.createBinary`）写入附件，多片中断／失败时提示已保存文件清单，零笔记正文改写。

### 8.2 验证结果（Windows 桌面端，Obsidian 1.15.1，测试库 `vml-test-vault`，默认主题）

1. **自动化构建、测试与移动端安全扫描**：
   - `npm run check && npm run build` 全绿：`tsc -p .` 0 错误、`eslint .` 0 错误（`src/` 与 `main.ts` 0 警告）、`npm test` **709 / 709** 项单元测试通过（含新增 [tests/exportSource.test.ts](../../tests/exportSource.test.ts)、[tests/staticExport.test.ts](../../tests/staticExport.test.ts)、[tests/pngTiles.test.ts](../../tests/pngTiles.test.ts)、[tests/pngCapture.test.ts](../../tests/pngCapture.test.ts)、[tests/exportPngCommand.test.ts](../../tests/exportPngCommand.test.ts) 与扩充后的 [tests/printView.test.ts](../../tests/printView.test.ts)、[tests/releaseNotes.test.ts](../../tests/releaseNotes.test.ts)、[tests/webEmbed.test.ts](../../tests/webEmbed.test.ts)）。
   - 扫描生产构建产物 `main.js`（`732,633` 字节）：静态 `require()` 目标仅包含 Obsidian 与 5 个 CodeMirror 外部模块，零静态 `electron`、`@electron/remote` 或 `node:*` 导入，仅含 1 处受 `Platform.isDesktopApp` 保护的延迟 `win.require("@electron/remote")`。
2. **真机暴露并当场闭环修复的 2 项 Chromium `<video>` 缺陷**：
   - **D1（视频过早跳过等待）**：实测 Chromium 在刚插入 `<video src="...#t=0.001" preload="auto">` 时同步处于 `networkState === 3`（`NETWORK_NO_SOURCE`），原早退判断绕过了等待导致 `handle.ready` 在 `readyState=0/1, seeking=true` 提前结束。修复：移除 `networkState === 3` 早退（保留无源 `<video>` 跳过与 `video.error != null` 终态处理），`waitForVideoFrames: true` 严格等待 `readyState >= 2 && !video.seeking`（监听 `loadeddata`/`canplay`/`seeked`/`error`）。复测冷启动 `149ms`、热缓存 `43ms`，均以 `readyState=4, seeking=false, 896×1280` 完备就绪。
   - **D2（静态导出带出视频原生黑转圈与控制条）**：实测 `video.controls = true` 会令 Chromium 在 `#t=0.001` seek 后持续绘制居中黑色加载转圈及底部控制条。修复：在 `layoutView.ts` 改为 `video.controls = !options.staticExport` 并仅在交互视图挂载 `isolateMediaControls`。复测 `Luna` PNG 与 PDF 第 3 页均为干净首帧，实时预览与阅读视图仍保持 `controls = true`。
3. **真机验收矩阵实测数据（`dev:errors` 全程为空）**：

| 验收项 | 实测结果 |
| --- | --- |
| `plugin.api.exportV1` 契约 | `version === 1`；未挂载／零宽容器按预期拒绝；800px 挂载宿主 `continuous` `15ms`、`paged` `3ms` 就绪；幂等 `dispose()` 仅移除 `.vml-static-content`，调用方兄弟节点零改动 |
| 含 `.mp4` 整篇 PNG（`Luna 多图排版测试.md`，阅读视图） | `1155ms`，`1500×5265` RGBA（`2,509,308` B），0 透明行；目视确认多图 `8px` 间距、干净视频首帧（无转圈／控制条）、Callout 调宽、交叉引用 `图 1`–`图 6` 均正常 |
| 超长多分片 PNG（`wrap-multi.md`，实时预览，1.0× / 1.25× 缩放） | `1.0×` 缩放（`dpr=1.875`）：`1732ms`，2 分片（`1500×10666` + `1500×7080`）；`1.25×` 缩放（`dpr=2.34375`）：`2194ms`，3 分片（`1875×8533` ×2 + `1875×5118`）；哨兵全通过、0 透明行、零横缝零截断 |
| 弹出窗 PNG（单弹出窗 + 双弹出窗且目标 1.25× 缩放） | 单弹出窗 `Luna`（`724ms`，`1250×4271`）与双弹出窗 `text-test.md`（`456ms`，`popDpr=1.953125`）均精确命中目标窗口并完成导出 |
| 选区消歧、半块选区、阅读视图忽略隐藏选区与嵌套子目录写入 | 重复图片 `[3, 1]` 选区 + `@fig:second` 耗时 `330ms`（`1500×1361`），仅输出 `[3, 1]`（`594px` vs `198px`）且保留全文编号 `图 2`；半块选区（行内起选／残缺 opener）`388ms`/`422ms`，零扩张零注释泄漏；阅读视图存在 195 字符隐藏编辑器选区时仍导出整篇（`483ms`）；指向不存在嵌套附件子目录自动建目录写入成功（`465ms`） |
| Phase 1 PDF 与实时预览回归 | 5 份 PDF 全部 `blankPages: []`、多图间距 `6.0pt / 8.0px`；实时预览高度拖动 `Esc` 取消零写入、松手提交 `height: 263` 与一步撤销完全还原；恢复后 116/116 原笔记、`app.json` 与 4 份插件备份文件 SHA-256 100% 一致 |

### 8.3 未复测范围与后续边界

- **未在真实移动端（Android / iOS / iPadOS）真机运行本轮构建**：已通过 `main.js` 静态导入扫描与单元测试验证移动端安全隔离（无静态 Electron／Node 导入、`export-as-png` 仅桌面注册），真机加载留待移动端实测窗口补测。
- **未在第三方 Better Export PDF / Export Image 实装插件中做端到端二进制联动复测**：已通过单元测试覆盖未挂载 `.print` 宿主、`.blockid` 保留、`isInsideStaticExport` 重入保护与 `plugin.api.exportV1` 契约。
- **未在 macOS / Linux 桌面环境及第三方主题（如 Maple / Blue Topaz）复测 PNG 截图**：Windows 桌面端默认主题与 1.0×／1.25× 缩放、弹出窗已完整实测。
- **Phase 3（统一 PDF / PNG 导出预览与网页嵌入）已在下方第 9 节合入 `feat/export-and-unified-multirow`；Phase 4（Typst / LaTeX Pandoc Filter）见 [Phase 4 任务记录](../plans/export-phase4-pandoc-filter.md)**。

---

## 9. Phase 3 与 PR 审阅迭代记录：统一导出预览、网页嵌入与回归修复（2026-12-03–2026-12-04）

分支：`feat/export-and-unified-multirow`（由 `feat/print-width-preview` 合入并统一为双标签导出预览，同步纳入后续审阅回归修复）。

### 9.1 核心实现与关键演进

- **对齐 Obsidian 原生 PDF 参数的纯纸面几何 [src/export/paperPresets.ts](../../src/export/paperPresets.ts)**：
  - 对齐 Obsidian 原生 PDF 导出下拉框的 6 种纸张尺寸（`A3`、`A4`、`A5`、`Legal`、`Letter`、`Tabloid`）、纵／横向、3 种页边距预设（`default` `10.16 mm` / `0.4 in`、`small` `0 mm`、`none` `0 mm`）与 `10..100%` 缩放比例（按 `(paperMm - 2 * marginMm) * (96 / 25.4) / (downscalePercent / 100)` 换算真实版心 CSS 像素）。
  - `computeFitScale` 仅用于窄屏／窄窗下的展示缩放（`transform: scale(...)`），永不改写内部版心测量宽度；`computePageGuideOffsets` 计算近似分页参考线 Y 偏移（明确标注为纸面高度参考线，非 Chromium 精确行断点）。
- **PNG 导出配置与桌面另存为 [src/export/pngSettings.ts](../../src/export/pngSettings.ts)、[src/desktop/electronCapture.ts](../../src/desktop/electronCapture.ts)、[src/desktop/capturePng.ts](../../src/desktop/capturePng.ts)、[src/desktop/pngTiles.ts](../../src/desktop/pngTiles.ts)、[src/commands/exportPng.ts](../../src/commands/exportPng.ts)**：
  - 支持 `320..1600 px` 排版宽度（`640` / `800` / `1080` 快捷预设，预览宽度受当前窗口宽度约束）、`0` / `16` / `32` / `48 px` 留白与保存目标切换（桌面系统「选择保存位置…」另存为对话框 `"dialog"` 或「库内附件目录」`"vault"`），其中另存为路径支持防冲突多片外部文件写入；修复非整数 DPI 下底端回退滚停对齐与尾端截断。
- **结构化分页降级报告与网页嵌入导出 [src/view/printPagination.ts](../../src/view/printPagination.ts)、[src/export/contract.ts](../../src/export/contract.ts)、[src/view/staticExport.ts](../../src/view/staticExport.ts)、[src/view/webEmbed.ts](../../src/view/webEmbed.ts)**：
  - [src/export/contract.ts](../../src/export/contract.ts) 为 `StaticExportRequest` 新增可选 `renderWebEmbeds?: boolean`。PDF（及默认关闭时）渲染离线安全的 `.vml-web-card` 可点击链接卡片；PNG 预览与桌面 PNG 导出启用 `renderWebEmbeds: true`，经 `promoteLazyWebFrames` 与 `createWebFrameTracker` 限时等待 `<iframe>` 加载，并配合 `electronCapture.ts` 逐片 OOPIF 预热截图。
  - `finalizePrintPagination` 返回 `PrintPaginationReport`（`totalLayouts`、`unfloated`、`stacked`、`breakable`、`kept`），将真正触发降级的 `unfloat-flow`（含级联失去伴随正文的次级浮动）与 `stack-columns` 与同样带 `.vml-print-flow` 类的普通非浮动 `flow-text` 严格区分；经 `renderPrintPreviewStaticExport(app, request, onPagination)` 回传弹窗。
- **统一只读导出预览弹窗与菜单命令 [src/view/printPreviewModal.ts](../../src/view/printPreviewModal.ts)、[src/commands/register.ts](../../src/commands/register.ts)、[src/view/messages.ts](../../src/view/messages.ts)、[styles.css](../../styles.css)**：
  - 统一「导出预览…」入口：跨端命令 `preview-print-layout`（`"Preview print layout"` / `"预览纸面排版"`，无默认快捷键）与笔记 `file-menu`「导出预览…」（始终预览整篇笔记）；桌面端 `export-as-png`（`"Export as PNG"` / `"导出为 PNG"`）与编辑器选区菜单「将选区导出为 PNG…」直接进入 **PNG** 标签页（无默认快捷键），移动端仅显示 **PDF** 标签页（零 Node／Electron 导入）；卸载插件时经 `plugin.register(...)` 自动关闭弹窗并释放句柄。
  - **PDF** 标签页采用浅色纸面样式渲染分页预览，支持一键触发 Obsidian 原生 PDF 导出（`workspace:export-pdf`）并附带参数匹配提示；**PNG** 标签页实时预览连续排版效果、预估像素尺寸与多分片参考线，一键直接导出 PNG。
  - 打开前同步冻结活动 `MarkdownView` 快照（编辑态读 `editor.getValue()`，阅读态读 `getViewData()`，含 `cssclasses` 与 RTL），零笔记改写；切换标签／参数均立即 `dispose()` 旧句柄并配合代次守卫从头重渲；测量期间移除缩放变换（`.vml-print-preview--measuring`）确保 `getBoundingClientRect()` 按 1:1 真实版心像素测量。
  - 降级汇总条位于测量纸面之外，提供可点击跳转高亮按钮（滚动定位并短暂描边高亮对应降级块）；`.vml-print-preview__sheet` 以 `calc(var(--vml-preview-page-height, 1000px) * 0.82)` 替代 `82vh`。
- **PR 审阅回归修复（`5f6d4c4`）**：
  - **代码围栏选区重开**：[src/markdown/lineContext.ts](../../src/markdown/lineContext.ts) 新增 `resumeCodeFence`，[src/export/sourcePlan.ts](../../src/export/sourcePlan.ts) 在选区起始于围栏代码内部时重开安全围栏并将 `leadingContext` 置为 `"text"`，既不拷入未选代码或宿主列表前缀，也避免后续正文被困在未闭合代码块中。
  - **Markdown 渲染阶段统一超时**：[src/view/staticExport.ts](../../src/view/staticExport.ts) 新增 `renderBeforeDeadline`，确保 `timeoutMs` 覆盖 `MarkdownRenderer.render(...)` 自身阻塞并在超时后立即中断清理。
  - **多图比例行交互与边界对齐**：[src/layout/rowGeometry.ts](../../src/layout/rowGeometry.ts) 的 `resizeProportionedPair` 在列宽已窄于 `MIN_COLUMN_WIDTH` 时以起始列宽为上限避免拖动跳变；[src/view/interactions.ts](../../src/view/interactions.ts) 在无保存行高的 `.vml-row--proportioned` 行同样启用比例列宽拖动，行高手柄从实际绘制高度起拖并支持超过 `900px` 的自动行高预览与超限回退。
  - **块操作、RTL 交换与查看器联动**：[src/layout/edits.ts](../../src/layout/edits.ts) 保留 V2 自定义 `kind`、拒绝将带自定义 `kind` 的文字块合并升级为 V3 媒体，并拒绝拆出含顶格 `+++` 的文字栏；[src/layout/geometry.ts](../../src/layout/geometry.ts) 与 [src/view/blockDrag.ts](../../src/view/blockDrag.ts) 补齐 RTL 对侧拖动交换判定；[src/view/mediaViewer.ts](../../src/view/mediaViewer.ts) 接入附件原位刷新跟踪并在复制时使用实时刷新后的图片源；[src/view/interactions.ts](../../src/view/interactions.ts) 在 `vml-pointer-tracking` 期间屏蔽 `Ctrl/Cmd+C` 嵌入复制误触发。

### 9.2 验证状态与未复测范围

- **自动化检查**：`npm run check`（`tsc -p .` 0 错误、`eslint .` 在全部源码零错误零警告、`node --test` **787 / 787** 项测试通过，含新增与扩充的 [tests/paperPresets.test.ts](../../tests/paperPresets.test.ts)、[tests/printPreviewModal.test.ts](../../tests/printPreviewModal.test.ts)、[tests/exportSource.test.ts](../../tests/exportSource.test.ts)、[tests/staticExport.test.ts](../../tests/staticExport.test.ts)、[tests/rowGeometry.test.ts](../../tests/rowGeometry.test.ts)、[tests/interactionsSizing.test.ts](../../tests/interactionsSizing.test.ts)、[tests/mediaRefresh.test.ts](../../tests/mediaRefresh.test.ts)、[tests/imageCopy.test.ts](../../tests/imageCopy.test.ts)、[tests/swapAndMerge.test.ts](../../tests/swapAndMerge.test.ts)、[tests/detachText.test.ts](../../tests/detachText.test.ts)）与 `npm run build`（生产 `main.js` 零静态 Electron／Node 导入）通过。
- **桌面真机验收（Windows 11／Obsidian 1.15.1／`vml-test-vault`／默认主题）**：已完成 Phase 1–3 统一 PDF／PNG 导出预览弹窗、桌面另存为、非整数 DPI 多片拼接、弹出窗截图、网页嵌入与视频首帧、附件原位编辑刷新、图片与嵌入复制、图文位置交换、文图直接合并与文字栏拆出等实机场景验收，开发控制台 `dev:errors` 为空。
- **未复测范围**：移动端真机（Android / iOS / iPadOS）运行时、macOS / Linux 桌面截图、第三方 Better Export PDF 二进制端到端联动，以及第三方 Obsidian 主题（如 Maple、Blue Topaz）下的真机视觉复测。
