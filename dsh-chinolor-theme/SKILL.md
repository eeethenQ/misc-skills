---
name: dsh-chinolor-theme
description: Port the VSCode "Chinolor" colour scheme (iwyvi.chinolor) onto DeepSeek Harness Web and Desktop as a theme plugin controlled by the plugin enable/disable switch. Covers reading Chinolor light/dark palettes, mapping them onto DSH theme tokens, the DSH client-plugin contract, verification, and installing into the `web` and `desktop` profiles. Use when asked to adapt Chinolor (or another VSCode theme) to DSH, build a DSH theme plugin, or fix a theme plugin that installs but does not visibly apply, makes surfaces transparent, or cannot be toggled off.
---

# DSH Chinolor 主题适配（Web + Desktop）

把 VSCode 的 Chinolor 配色做成一个 DSH 主题插件：**浅色/深色两套完整配色**，由插件管理器的启用/停用开关控制，不新增设置行。本流程在 DSH 0.2.2-rc.3 的 Web 与 Electron Desktop 上验证过，并在 0.3.0-rc.2 上复核（`overrideTokens` 仍在，241 个 `--dsw-*`、230 个跟随）；换别的 VSCode 主题时替换源文件即可。

## 0. 形态与原则（先定死）

- 只做一个“上色”插件：用 `ctx.theme.overrideTokens(id, tokens)` 叠 token 覆盖层。
- **不要** `ctx.theme.register()`：它的 `tokens` 是 `Record<string, string>`，传 `{light,dark}` 会存成 `"[object Object]"` → 变量失效 → 依赖它的背景 `transparent` → 对话框/设置页透明。
- **不要**在 `settings.general.item` 加设置行：插件管理器已有开关；第三方主题 id 永远不等于 `preference`，选中态不存在。
- 不自带深浅开关，跟随「设置 → 通用 → 外观」；浅/深两套都要定义完整，缺哪边就露另一边的残留色。
- 退出还原靠 `ctx.effect` 返回的 layer disposer，**不要**用 `ctx.on('dispose')`（不会被调用）。

## 1. 读源配色

Chinolor 扩展（浅/深两个 JSON）：

- `~/.vscode/extensions/iwyvi.chinolor-<ver>/themes/Chinolor-light-color-theme.json`
- `~/.vscode/extensions/iwyvi.chinolor-<ver>/themes/Chinolor-color-theme.json`

`colors` 是 UI 键（`editor.background`、`sideBar.background`…），`tokenColors` 是语法高亮（scope + `foreground`）。

```bash
python3 -c "
import json,glob
for f in glob.glob('/home/*/.vscode/extensions/iwyvi.chinolor-*/themes/*.json'):
    d=json.load(open(f)); print(f, d.get('type'), len(d.get('colors',{})), len(d.get('tokenColors',[])))
"
```

**不要照抄 VSCode 键名**：DSH 是「基础色板 `--dsw-static-*` → 别名层 `--dsw-alias-*`/`--dsw-specific-*`」两层，要做语义映射（侧栏背景 → 侧栏表面，前景 → 墨色）。VSCode 的 8 位 hex 带 alpha，抄过来会让表面透明，必须改 6 位。

Chinolor 实测关键色：

| 角色 | 浅色 | 深色 |
|---|---|---|
| 基础底 | `#f8f4ed` 宣纸 | `#2b312c` 墨绿 |
| 抬升表面 / 侧栏 | `#fbf8f3`/`#f5f1ea`/`#f0ebe2`；侧栏 `#eee8e0` | `#363433`/`#3d3f3b`/`#474b4c`；侧栏 `#1e201f` |
| 主墨色 | `#1e201f` | `#e4dfd7` |
| 次/三级墨色 | `#6b7570`/`#8f9892` | `#9aa69b`/`#8a988e` |
| 强调（链接/交互） | `#1781b5`/`#619ac3` | `#8abcd1`/`#619ac3` |
| error / success / warning | `#c73340`/`#749b36`/`#a8613f` | `#ee3f4d`/`#96c24e`/`#e08a5f` |
| 语法 keyword/string/function | `#b05480`/`#94720c`/`#1781b5` | `#d276a3`/`#f9d367`/`#8abcd1` |
| 注释 | `#8f9892` | `#7c8a80` |

浅色语法色保留色相、压低明度（`#fc6315→#cf510f`、`#b78d12→#94720c`），否则在白纸上发灰不可读。

## 2. 读 DSH 当前版本的 token 声明

权威来源是已安装的 `@deepseek-ai/dsh-client-ui-theme`：

- npm 安装：`$DSH_INSTALL_DIR/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css`（另看 `base.css`、`shiki.css`）
- 桌面版：同一路径在 `app.asar` 里，用 Electron 的 asar 感知读取：
  `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" ...`，或 Host 文件读工具。

0.2.2-rc.3 实测：约 **238 个 `--dsw-*`**；0.3.0-rc.2 为 241 个。浅色在 `body {}`，深色在 `body[data-ds-dark-theme] {}`；`html[data-platform='darwin'] body` 里有 macOS 专属玻璃/染色 token。

- `--dsw-static-*` 是基础色板（`neutral-bluish-00..1000`、`neutral-00..1000`、`blue`、`deepseek`、`green`、`red`、`amber`、`violet`），原生两模式取值相同；别名通过 `var(--dsw-static-*)` 派生。
- 不必枚举 200 多个别名：重设 `--dsw-static-*` 阶梯 + 少量字面量别名（边框/hover、菜单、json-tree、file-diff、`--shiki-*`），227/238 自动跟随（0.3.0-rc.2 为 230/241）。故意保留的 11 个：`--dsw-alias-bg-mask-1/2/3`、`-bg-mask-photo`、`-bg-mask-drop`、`--dsw-alias-border-inverted*`、`--dsw-alias-button-tool-bar-fill*`、`--dsw-specific-file-upload-track`。
- 易错命名：菜单表面是 **`--dsw-menu-surface-fill`**（不是 `--dsw-alias-menu-surface-fill`）；没有 `--dsw-static-deepseek-950`，`--dsw-static-neutral-bluish-*` 没有 250 档。

主题服务（`dsh-client-ui-theme/src/client/index.ts`、`dsh-client-ui-layout/src/client/theme-presenter.ts`）：

- 服务名 **`theme`**（`ctx.provide('theme', theme)`，0.3.0-rc.2 在 `index.ts:636`）。
- `ctx.theme.overrideTokens(source, tokens)`（0.3.0-rc.2 在 `index.ts:405`）：每个 token 收 `{ light, dark }` 字符串；一源一层；返回 disposer；移除层后重发 `theme/change`，`ThemePresenter` 把之前写到 `body.style` 的变量逐个撤回。
- `ThemePresenter` 挂载时先 `apply(ctx.theme.getTheme())` 再订阅 `theme/change`，所以插件与服务加载顺序无关。
- `validateOverrides` 运行时校验：bare string 直接抛错。

完整 136 项映射见 `references/palette-map.md`；契约原文与源码位置见 `references/theme-contract.md`。

## 3. 写包（单包、单客户端模块）

```
dsh-chinolor-theme/
├── package.json
├── cordis.patch.yml
├── index.js            # 宿主半侧：空 apply
├── client/index.js     # 浏览器半侧：IIFE + 调色板 + overrideTokens
└── scripts/            # verify-theme-plugin.mjs / mutation-test.mjs / preview-palette.mjs
```

`package.json`：

```json
{
  "name": "dsh-chinolor-theme",
  "version": "0.1.0",
  "type": "module",
  "main": "index.js",
  "exports": {
    ".": "./index.js",
    "./client": "./client/index.js",
    "./package.json": "./package.json"
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-ui-theme"] }
  }
}
```

- `exports["./client"]` 指向浏览器半侧；`dsh.client.platform` 必须 `"web"`（桌面版也用同一套 Web 客户端）；`"./package.json"` 导出保留（旧发现逻辑需要，新版本 `nearestPackage` 已能命中，留着无害）。
- `dsh.client.inject` 是**客户端模块依赖的包 id**（模块到达顺序）；factory 返回的 `inject: ['theme']` 是 **Cordis 服务名**——不要混淆。

`cordis.patch.yml`：

```yaml
- insert:
    - id: dsh-chinolor-theme
      name: 'dsh-chinolor-theme'
```

`id`/`name` 行不要写行尾注释（市场预检用行锚定正则抓值）。

`index.js`：

```js
export const name = 'dsh-chinolor-theme'
export function apply() {}
```

`client/index.js`：**整文件包进 IIFE**。宿主把所有包 client 产物拼进同一个经典 `<script>`（`buildComboScript` 只是 `source += 源码 + ';\n'`，0.3.0-rc.2 在 `dsh-client-modules/src/index.ts:468`），顶层 `const ID` 撞名会导致整个文件**解析期**失败、一行不跑。`__ModuleLoader__.load` 只能注册一次，`id` 必须等于包名；不要 `require()` 同包子文件（每包一个 factory）。

```js
;(() => {
  'use strict'
  const ID = 'dsh-chinolor-theme'
  const LOG = '[' + ID + ']'

  const LIGHT = { /* '--dsw-static-neutral-bluish-00': '#f8f4ed', ... */ }
  const DARK  = { /* 同 key 的深色表 */ }

  function buildOverrides() {
    const tokens = {}
    for (const name of Object.keys(LIGHT)) tokens[name] = { light: LIGHT[name], dark: DARK[name] }
    return tokens
  }

  function apply(ctx) {
    const theme = ctx.theme
    if (theme === undefined || typeof theme.overrideTokens !== 'function')
      throw new Error(`${LOG} ctx.theme.overrideTokens is unavailable`)
    const tokens = buildOverrides()
    ctx.effect(() => theme.overrideTokens(ID, tokens), `${ID}: Chinolor token layer`)
    console.info(`${LOG} palette layer installed (${Object.keys(tokens).length} tokens)`)
  }

  window.__ModuleLoader__.load({
    id: ID,
    factory() { return { name: ID, inject: ['theme'], apply } },
  })
})()
```

调色板：

- 浅色：`--dsw-static-neutral-bluish-00..1000` 从 `#f8f4ed` 逐级到 `#1e201f`。
- 深色：同向 `00 #f8f4ed` 到 `1000 #1e201f`，表面用 850..950（`#3d3f3b`/`#363433`/`#2b312c`），墨色用 50..400（`#e4dfd7`/`#9aa69b`/`#8a988e`）。
- 显式别名：`--dsw-alias-bg-layer-1/2/3`、`-bg-overlay`、`-bg-module-platform`、`--dsw-specific-sidebar-fill` 等表面；边框/hover 用 ink 的 rgba；`--dsw-menu-surface-fill`；json-tree / file-diff 字面量；`--shiki-*` 11 个槽位。
- **不要**覆盖 `html[data-platform='darwin']` 作用域的 `--dsw-specific-sidebar-glass-*` 等（inline 会盖掉 vibrancy）；`--dsw-specific-sidebar-fill` 覆盖后 macOS tint/wash 自动跟随。
- 只写 6 位 hex / `rgb()`，不写 8 位 hex；DSH 不透明的 token 你也不能给半透明。全部值成对 `{light,dark}`。

## 4. 先验证再安装

`node scripts/verify-theme-plugin.mjs <插件目录>`（技能自带）至少检查：

1. 清单：`exports["."]`、`exports["./client"]`、`exports["./package.json"]`、`dsh.bundle.patch` 存在且含自己的行、`dsh.client.platform === 'web'`、宿主 `apply` 可导入、只有单个客户端 `.js`。
2. 在 VM 里**真跑** `client/index.js`：`__ModuleLoader__.load` 恰好一次、`id` 等于包名、`factory` 可调、`inject` 含 `theme`、`ctx.effect` 收到 layer disposer、无 `ctx.on('dispose')`、无 `slots` 设置行。
3. 拼接测试：前面拼一个声明 `ID`/`LOG`/`LIGHT`/`DARK`/`apply` 等顶层变量的邻居包再解析——不能报 `Identifier '...' has already been declared`。
4. token：值是 `{light,dark}` 字符串对、无 `[object Object]`、无 8 位 hex、可解析为颜色；名字必须在真实 DSH 声明里存在（拼写守卫）。
5. 透明度：对着真实 CSS 解析 `var()` + `color-mix()`；DSH 不透明的 token 你也不能透明；必覆盖表面逐个检查不透明且确实变色；主/次文字对底 4.5:1；浅底亮度 >0.5、深底 <0.2。
6. 覆盖率：报告多少 `--dsw-*` 跟随了配色、哪些仍是 DSH 原值。

变异测试：把 `templates/mutation-test.mjs` 与 `templates/preview-palette.mjs` 复制到插件 `scripts/` 目录后运行；`mutation-test.mjs` 注入 14 种真实 bug（顶层泄漏、缺 IIFE、8 位 hex、透明表面、bare string、`ctx.on('dispose')`、多模块 `require`、缺 `./package.json`、id 不匹配、拼写错、浅/深互换、宿主无效、设置行、必覆盖表面未变色），每条必须让 verifier 变红。**变异测试全绿才算验证可信。**

预览：`node scripts/preview-palette.mjs` 生成 `palette-preview.html`，用 headless Chrome 目检：

```bash
google-chrome --headless=new --disable-gpu --no-sandbox \
  --user-data-dir=/tmp/chrome-theme --window-size=1360,1200 \
  --screenshot="$PWD/palette-preview.png" "file://$PWD/palette-preview.html"
```

## 5. 安装（Web 与 Desktop 分开）

`$DSH_HOME`（默认 `~/.dsh`）下每个 profile 独立；`web` 与 `desktop` 的包、启用、锁文件互不影响。

### Web

```bash
dsh plugin --profile web add link:/abs/path/to/dsh-chinolor-theme
```

- 依赖写进 `$DSH_HOME/profiles/web/package.json`，bundle 追加进 `dsh.profile.bundles`（因为声明了 `dsh.bundle`）。
- 确认：`cat ~/.dsh/profiles/web/package.json`；`dsh --profile web --dump-config | grep -A2 chinolor`（需可写 profile——它会重写占位 `cordis.yml`）。
- 运行中的 `dsh web` 不热更新 profile 栈：**完整重启 `dsh web` 进程**，不是刷新浏览器页面。

### Desktop

- 桌面版是 Electron 应用，但客户端就是同一套 Web 客户端；插件机制、`--dsw-*` token、`overrideTokens` 完全一致。安装位置是保留 profile **`$DSH_HOME/profiles/desktop`**（不是 `web`）。
- 桌面版自带 dsh 运行时（安装目录 `resources/app.asar`）和自带 CLI/pnpm；用应用 UI 的插件管理器安装，或用随桌面版分发的 CLI：`dsh plugin --profile desktop add link:/abs/path/to/dsh-chinolor-theme`（PATH 里的 `dsh` 版本须与桌面运行时一致；`engines.dsh`/peer 不满足会被拒）。
- 重启同理：**完全退出 DSH Desktop 再启动**（Electron 启动私有 Desktop Host、加载打包 Web 资源；仅刷新窗口不重读 profile）。应用内 Shell 插件事务走自带 pnpm，与 Web profile 互不影响。
- 原生外壳：`ThemePresenter` 还写 `html[data-ds-theme-source]`，preload 把它镜像给 `nativeTheme.themeSource`；`colorScheme` 仍由 DSH 的浅/深决定，所以**标题栏/原生 chrome 跟随 DSH 外观，不会变成纸色/墨色**（页内颜色才走 token 层）。

`link:` 依赖指向源目录：**移动或删除源目录会让插件失效**。

## 6. 重启后确认与排障

Console：

```js
__DSH_BOOT__.entries.map(e => e.id).filter(id => id.includes('chinolor'))
// 期望 ['dsh-chinolor-theme']
```

- 空数组 → 未发现：查 `exports["./package.json"]`（旧版本）、`dsh.client.platform === "web"`、`exports["./client"]`、bundle 列表、是否真重启了进程。
- 有但颜色没变 → 激活失败：看 `[dsh-chinolor-theme]` 前缀日志；常见为 `inject` 服务名写错（永久等待）、`apply` 抛错、`ctx.theme` 不在。
- 界面透明 → 非法值 / 8 位 hex / 半透明覆盖了不透明表面。
- 开关关不掉 → 清理没用 `ctx.effect` 返回的 disposer（`ctx.on('dispose')` 或 `apply` return cleanup 都不会被调用）。
- 停用后 `document.body.style` 应与启用前一致（`ThemePresenter` 只撤回它写过的变量）。

## 7. 本次实证参数

- 覆盖 136 个 token 项（浅/深各一份）；0.2.2-rc.3 上 238 个 `--dsw-*` 中 227 个跟随，0.3.0-rc.2 上 241 个中 230 个跟随；11 个故意保留。
- 验证 41/41 全绿；变异测试 14/14 被捕获；`palette-preview.png` 目检浅/深两套一致。
- 浅色语法：keyword `#b05480`、string `#94720c`、function `#1781b5`、constant `#cf510f`、comment `#8f9892`；深色：`#d276a3`、`#f9d367`、`#8abcd1`、`#fb9968`、`#7c8a80`。
- 结论口径：本地测试桩不能比真实环境宽松（只加载声明入口、产物与撞名邻居拼接后再解析、断言对着 DSH 真实源码）；声称「已验证」前先做变异测试。
