# misc-skills

A collection of agent skills.

## Skills

### [dsh-chinolor-theme](dsh-chinolor-theme/SKILL.md)

把 VSCode 的 **Chinolor** 配色适配成 DeepSeek Harness（DSH）主题插件的完整流程，覆盖 **Web** 与 **Desktop**（Electron）两种形态：

- 读取 Chinolor 浅色/深色两套源配色（`colors` + `tokenColors`），做语义映射，而不是照抄 VSCode 键名
- 通过 `ctx.theme.overrideTokens()` 叠一层 `{light, dark}` token 覆盖层，由插件管理器启用/停用，不新增设置 UI
- 覆盖 DSH 的 `--dsw-*` 体系（当前版本 241 个中 230 个跟随配色），包括 `--shiki-*` 语法高亮
- 自带 41 项验证脚本、14 个变异测试、配色预览生成器，以及可复现的 palette 全表与主题契约
- 给出 Web（`web` profile）与 Desktop（`desktop` profile）各自的安装、重启与排障步骤

![Chinolor for DSH — light and dark](dsh-chinolor-theme/palette-preview.png)
