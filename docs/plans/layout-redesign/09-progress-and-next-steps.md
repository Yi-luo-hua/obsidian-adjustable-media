# 09 待办与路线图

更新于 2026-12-25。当前公开版本为 **2.2.0**（见 [项目状态](../../STATUS.md)），工作树与分支位置见 [WORKTREES](../../WORKTREES.md)。本页只跟踪**尚未完成或待推进的工作**；已交付项见下文“已完成并发布”汇总，过程记录见 [历史归档索引](../../archive/README.md)。

## 待推进任务（Backlog）

| 任务 | 现状与卡点 | 下一步 |
| --- | --- | --- |
| **W02 / W03 / W04 / W05（R1：完整浮动规划器）** | `codex/w02-candidate-measurement`（`d680ce6`）保留在独立工作树，尚未合入 `main`；包含 W02 候选测量缓存与 W03 纯浮动约束原型 | 补齐真实边距与正文流、源顺序、`skip` / EOF 与版本化 `ready`；随后接入菜单与真实手势（W04），并完成集成与性能验收（W05 / P6） |
| **35：拖动布局块动画效果与放置预览** | 2026-10-10 已确认需求规格（[35](35-block-drag-animation-preview.md)），**代码未开始** | 依赖 W03 提供完整放置预览数据后，在 W04 实现动画开关与过渡，W11 复用触摸交互 |
| **W06（R2：并列组 `ParallelGroup`）** | `P0b` / `P0c`、`P4` / `P5` 未实施，[ADR 0001](../../adr/0001-explicit-layout-relations.md) 与 [ADR 0002](../../adr/0002-versioned-flat-groups.md) 仍为 `proposed` | 注意 `v:3, kind:"media"` 已被 Mermaid（0.8.0）和网页嵌入（0.9.4）占用；并列组设计需使用独立 `kind` 与格式，并通过兼容与出口验证后再开放创建入口 |
| **移动端增量复测（0.9.0–2.1.0）** | 完整的跨平台真机验收记录停在 `0.8.0`（[移动适配记录](mobile-adaptation.md)） | 在代表性手机 / 平板上补充复测 0.9.0–2.1.0 的功能：Canvas、Callout 缩放、Excalidraw、表格包装、网页嵌入、整组图注、窄块横向摆放、外链图片、PDF++ 选区、PDF 纸面预览、附件实时刷新、图片复制与图文互转／拆出、连续追加与分行、单图缩放、布局对齐和自动图注 |
| **Open Issues 定位** | `#37`（阅读模式图片破图；2.0.0 已加入附件原位修改实时刷新，待用原始环境确认）、`#29`（靠右浮动使上方正文变半宽，暂未复现）仍为 Open | 收集用户最小复现笔记与主题环境，定位根因或确认修复 |
| **仓库分支清理** | 约 40 个已合入 `codex/*` 分支及未合入 `docs/readme-demo`（`d197c2f`）尚未清理（旧 0.9.0 / 0.9.6 残留工作树已移除） | 确认不需要保留后按 [WORKTREES](../../WORKTREES.md) 清理 |
| **导出 Phase 4：Typst / LaTeX Pandoc Lua Filter** | 方案与约束已对齐（[Phase 4 任务记录](../export-phase4-pandoc-filter.md)、[导出排版调研](../../research/EXPORT_LAYOUT_RESEARCH.md) §6），**代码未开始**；当前阻塞为本机未安装 `pandoc` / `lua` / `typst` 工具链 | 先确定本地安装 `pandoc`（+ `typst`）还是配套 GitHub Actions CI 验证环境，随后在独立分支 `feat/pandoc-lua-filter` 以真实 `pandoc -t native` AST 夹具驱动落地 `tools/pandoc/adjustable-media.lua` |
| **图片统一画幅与非破坏性裁剪／显示旋转（Tier 1 / Tier 2）** | 需求与三档路线已和 Codex CLI 对齐（[画幅与非破坏性裁剪规划](../image-framing-and-non-destructive-crop.md)），**代码未开始** | Tier 1 在独立分支 `feat/image-aspect-framing` 先落地行／单项级非破坏性 `aspect`（`1:1`／`4:3`／`16:9`／自定义 + `cover`）与可选粘贴预设（含版本化防旧版重排串图）；Tier 2 按需承接自由矩形裁剪弹窗（6 位小数精度）、焦点调整与 90° 显示旋转；像素副本导出留作按需 Tier 3，涂鸦标注不内置 |
| **导出与生态兼容补测及上游协同** | 2.0.0 的导出改动已完成 Windows 桌面默认主题验证，尚未覆盖部分外部环境 | 补测真实第三方 Better Export PDF 插件端到端导出、macOS / Linux 桌面 PNG 捕获及 Maple / Blue Topaz 等第三方主题；如需与 `obsidian-image-converter` 双开，可向上游提跳过 `.vml-layout` 与 `file-menu` 注册 PR |

## 已完成并发布（不再作为当前待办）

| 工作线 | 发布版本 | 说明 |
| --- | --- | --- |
| 图片快捷操作、触屏手柄与缩放 | 2.2.0 | [2.2.0 核验](../../releases/2.2.0-readiness.md) |
| 连续追加、单图默认尺寸、布局对齐与自动图注 | 2.1.0 | [2.1.0 核验](../../releases/2.1.0-readiness.md) |
| 多图比例布局、导出预览与图文操作 | 2.0.0 | 已随 2.0.0 发布，详见 [2.0.0 核验](../../releases/2.0.0-readiness.md) |
| P1 关系快照 / 运行期身份 / 统一写回保护 | 0.7.0 | 已合并并随 0.7.0 发布，后续迭代持续沿用 |
| W08 边框高亮开关（0.9.7 起默认关闭） | 0.7.2 / 0.9.7 | 已发布；1.0.0 新增边框颜色设置 |
| 手动文字分栏（`+++`） | 0.7.3 | 已发布，详见 [34](34-text-column-breaks.md) |
| W01 渲染稳定性与每窗格生命周期基础 | 0.8.0 | 已合入 `main` 并发布 |
| W09 / W10 Android、iPhone、iPad 基础支持 | 0.8.0 | `isDesktopOnly: false` 已发布，基础真机边界见 [移动适配记录](mobile-adaptation.md) |
| Mermaid 独立布局项与触摸拖动（V3） | 0.8.0 / 0.9.0 | 已发布，详见 [37](37-mermaid-layout-items.md) |
| W07 宿主段落边界与三视图间距对齐 | 0.8.0 / 0.8.2 / 0.9.1 / 0.9.5 / 0.9.7 / 1.0.0 | 已多轮修复并发布；剩余列表/首帧边界见 [STATUS](../../STATUS.md) |
| W11 统一触摸接入（V2 + Mermaid 部分） | 0.8.0 | 已随 0.8.0 发布；动画与完整规划器触摸复用继续随 W03/W04 推进 |

## 约束约定

- 完整规划交付门槛以 [05 交付与验收](05-delivery-and-validation.md) 为准（纯候选计算 p95 ≤ 8ms，同帧测量/应用回调累计 p95 ≤ 16ms）。
- 原文守恒、精确读回校验、取消零写入和一步原生撤销要求适用于所有后续改动，验证策略见 [开发指南](../../../AGENTS.md#日常验证与快速迭代)。
