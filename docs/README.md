# 文档索引

更新于 2026-12-04。当前公开版本为 **2.0.0**。

## 用户与功能说明

| 文档 | 内容 |
| --- | --- |
| [README（English）](../README.md) / [简体中文](../README.zh-CN.md) | 功能总览、操作方法与存储格式 |
| [安装说明](INSTALL.md) | 社区插件市场与手动安装步骤 |
| [常见问题](FAQ.md) | 兼容性、停用后行为与使用限制 |
| [功能示例](examples/README.md) | 内置离线指南（`Guide`）、Agent 参考指南（`AgentGuide`）、手动分栏与 Mermaid 样例 |
| [Excalidraw 布局媒体](features/excalidraw.md) | 本地 `.excalidraw` / `.excalidraw.md` 绘图布局与预览 |
| [PDF++ 矩形选区](features/pdf-plus.md) | PDF++ 的 `#page=N&rect=…` 嵌入作为布局媒体 |
| [网页嵌入布局](features/web-embeds.md) | `<iframe>`、YouTube、Twitter/X 嵌入与独立高度 |
| [Markdown 表格包装](features/tables.md) | 顶层表格右键包装为文字布局块 |

## 状态、设计与发布

| 文档 | 内容 |
| --- | --- |
| [项目状态](STATUS.md) | 当前版本、已知限制、未解决 Issue 与未复测范围 |
| [设计说明](DESIGN.md) | 存储格式、模块结构、写入规则与实测宿主行为 |
| [领域词汇](../CONTEXT.md) | 布局块、媒体行、浮动集合、并列组等术语定义 |
| [开发指南](../AGENTS.md) | 改写笔记原则、代码约定、测试库实测方式 |
| [发布流程](RELEASE.md) | 版本号检查、构建、标签、签名与插件目录提交 |
| [更新日志](../CHANGELOG.md) | 各版本变更记录 |
| [工作树与分支](WORKTREES.md) | 当前仓库工作树、未合入原型与待清理历史分支 |

## 规划与待办

| 文档 | 内容 |
| --- | --- |
| [待办与路线图](plans/layout-redesign/09-progress-and-next-steps.md) | 尚未完成的规划包、动画、移动端复测与遗留问题 |
| [导出排版调研与实施记录](research/EXPORT_LAYOUT_RESEARCH.md) | 三端统一多图几何、PDF 分页重构、静态导出核心与统一导出预览研究与验证 |
| [导出 Phase 4：Pandoc Filter](plans/export-phase4-pandoc-filter.md) | Typst / LaTeX Pandoc Lua Filter 方案约束与开工门槛 |
| [布局改进计划](plans/layout-redesign/README.md) | 完整浮动规划（R1）与并列组（R2）设计文档索引 |
| [拖动动画与预览](plans/layout-redesign/35-block-drag-animation-preview.md) | 待实现的整块拖动动画与放置预览规格 |
| [移动适配记录](plans/layout-redesign/mobile-adaptation.md) | Android / iPhone / iPad 历史真机基线与未复测边界 |
| [ADR](adr) | 仍为 `proposed` 的架构决策记录（`0001`、`0002`） |

## 历史归档

| 目录 | 内容 |
| --- | --- |
| [历史归档索引](archive/README.md) | 历次修复记录、早期验证与工作树清理快照 |
| [版本发布核验](releases) | 各版本更新弹窗正文（`*.en.md` / `*.zh-CN.md`）与发布核验（`*-readiness.md`） |
| [布局冲突研究](research/LAYOUT_CONFLICTS.md) / [基线探针](research/LAYOUT_PROBES.md) | 架构改进研究起点的历史背景 |
