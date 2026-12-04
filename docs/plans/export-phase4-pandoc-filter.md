# Phase 4 任务记录：Typst / LaTeX Pandoc Lua Filter

创建于 2026-12-03。背景研究与整体导出路线见 [导出排版调研](../research/EXPORT_LAYOUT_RESEARCH.md)（§6），项目待办总表见 [待办与路线图](layout-redesign/09-progress-and-next-steps.md)。

## 1. 目标与边界

- **目标**：提供独立的 Pandoc Lua Filter（建议路径 `tools/pandoc/adjustable-media.lua`），将 Adjustable Media 的 V2/V3 布局块及既有 `pandoc-crossref` 风格交叉引用，无损投影为学术排版后端代码：
  - **Typst**：`#grid` / `#figure` 等原生布局与编号结构；
  - **LaTeX**：`minipage` / `subfigure` / `figure` 等标准环境。
- **插件包体零耦合**：不向 Obsidian 插件核心（`main.js`、`styles.css`、`manifest.json`）引入任何运行时依赖或体积增长，不影响 `npm run check`、`npm run build` 与 `scripts/prepare-release.mjs` 发包流程。

## 2. 当前状态与前置阻塞

- **状态**：未开始代码编写（已通过方案评审与冲突排查）。
- **前置阻塞（工具链缺口）**：截至 2026-12-03，本地开发机仅安装了 `xelatex`、`pdflatex` 与 `node`，**尚未安装 `pandoc`（内置 Lua 5.4）、`lua`、`luajit` 与 `typst`**。
- **开工门槛（二选一，禁止提交未经实跑的盲写 Lua）**：
  1. **本地验证方案**：本机安装 `pandoc`（以及按需安装 `pandoc-crossref`、`typst`），本地运行 AST 夹具测试并配合已有的 `xelatex` / `typst` 实编译验证；
  2. **CI 验证方案**：在独立分支配套 GitHub Actions workflow，在云端自动安装 `pandoc`、`pandoc-crossref`、`typst`（与 LaTeX）运行端到端转换与编译检查。

## 3. 已对齐的关键技术约束

结合仓库格式规范与 Codex CLI（`gpt-6.2-astra`）审阅结论，实现时需遵守以下约束：

1. **复用 Pandoc 原生 Wikilink 读者**：优先基于 `markdown+raw_html+wikilinks_title_after_pipe` 处理基础 `![[a.png]]`，不手写重复 wikilink 解析器；开工第一步先用真实 `pandoc -t native` AST 夹具锁定 `|WxH` 语法、资源路径与同名附件策略。
2. **以真实 AST 夹具为准，不靠文本猜测**：Pandoc Markdown 读者会将连续图片行合并为包含 `SoftBreak` 的单个 `Para`，`<!-- vml ... -->` 注释可能解析为 `RawBlock` 或 `RawInline`。必须用真实 AST 夹具覆盖含/无空行、紧邻正文与围栏代码内伪标记，不依赖 `stringify()` 反推物理行。
3. **交叉引用单一编号权威与滤镜顺序**：
   - 滤镜链路须在 `pandoc-crossref` → `citeproc` **之前**将 VML 单项/整组图注（`{#fig:...}`）、表注（`{#tbl:...}`）及基础块公式 `\label{eq:...}` 规范为 `pandoc-crossref` 可识别结构，再生成后端排版壳，避免 `pandoc-crossref` 失明或双重编号。
   - **3 图同行不等价于 1 个含 3 子图的 figure**：除非存在显式整组图注（group caption），否则保留各图独立的 `{#fig:...}` 引用目标。
4. **V1 范围与显式降级策略**：
   - V1 暂不支持 LaTeX `wrapfigure` 与平衡多栏（`multicol`）；
   - 侧栏文字与手动文字分栏（`+++`）在 V1 按源顺序线性化输出；
   - V3 专属媒体（Mermaid、Excalidraw、PDF++ 选区、视频、`<iframe>`/网页嵌入）提供清晰、确定性的降级输出；
   - 遇到畸形注释或无法识别的字段时按原样保留正文，绝不吞字或丢段。

## 4. 分支策略与验收标准

- **分支管理**：从已合入导出能力的稳定基线切出独立分支 `feat/pandoc-lua-filter`（如前置 `feat/export-and-unified-multirow` 采用 squash 合并入 `main`，注意通过 `git rebase --onto main` 对齐，避免重放前置提交）。
- **目录规划**：
  - `tools/pandoc/adjustable-media.lua`：滤镜主脚本；
  - `tools/pandoc/README.md`（或双语说明）：安装依赖、命令行调用示例（Typst / LaTeX + `pandoc-crossref`）与 V1 降级边界说明；
  - `tools/pandoc/fixtures/`：覆盖多图行、权重比例、图注与交叉引用、V3 降级、畸形块与代码围栏伪标记的输入/AST 夹具及自动化回归脚本。
- **验收标准**：
  - 真实 `pandoc -t native` AST 夹具回归全通过；
  - Typst 端到端编译产出无报错、多图网格与图注/交叉引用正确；
  - LaTeX（`xelatex` / `pdflatex`）端到端编译产出无报错、交叉引用解析正确；
  - 既有插件 `npm run check`、`npm run build`、`npm run release` 零回归。
