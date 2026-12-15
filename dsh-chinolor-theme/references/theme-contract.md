# DSH theme plugin contract (verified against installed sources)

Paths are relative to `$DSH_INSTALL_DIR/node_modules/@deepseek-ai/` (npm install) or inside `app.asar` on Desktop.

## Theme service (client half)

`dsh-client-ui-theme/src/client/index.ts` (DSH 0.3.0-rc.2):
- `ThemeTokens = Record<string, string>` — line 72 (used by `register({tokens})`; flat string per token).
- `ThemeTokenModes = { light: string; dark: string }` — line 79.
- `ThemeTokenOverrides = Record<string, ThemeTokenModes>` — line 87.
- `register(definition)` — line 371 (tokens must be `Record<string,string>`; passing `{light,dark}` stores `"[object Object]"`, invalidating the variable and making dependent surfaces `transparent`).
- `overrideTokens(source, tokens)` — line 405. One layer per source, `{light,dark}` per token, returns disposer; removing the layer emits `theme/change`.
- `validateOverrides` — line 510; a bare string throws.
- `ctx.provide('theme', theme)` — line 636; service name is `theme`.

`dsh-client-ui-layout/src/client/theme-presenter.ts`:
- `appliedTokens` bookkeeping — lines 50, 97-101, 124-125.
- On mount: `presenter.apply(ctx.theme.getTheme())` then `ctx.on('theme/change', ...)` — layout owns the subscription and retracts only variables it wrote.

## Token declarations

`dsh-client-ui-theme/src/styles/design-platform.css`:
- `body { ... }` light declarations; `body[data-ds-dark-theme] { ... }` dark declarations.
- `--dsw-static-*` is the base palette (`neutral-bluish-*`, `neutral-*`, `blue`, `deepseek`, `green`, `red`, `amber`, `violet`), identical across schemes natively.
- `--dsw-alias-*` and `--dsw-specific-*` derive via `var(--dsw-static-*)`.
- `html[data-platform='darwin'] body` holds macOS-only glass/tint tokens.
- `base.css` and `shiki.css` hold shared/global tokens (`--shiki-*`).
- Token count: 238 unique `--dsw-*` in 0.2.2-rc.3; 241 in 0.3.0-rc.2.
- Native menu token is `--dsw-menu-surface-fill` (not `--dsw-alias-menu-surface-fill`).
- `--dsw-static-deepseek-950` and `--dsw-static-neutral-bluish-250` do not exist.

## Client module system

`dsh-client-modules/src/index.ts`:
- `buildComboScript` — line 468 (0.3.0-rc.2): raw concatenation `source += resource.source + ';\n'`; no IIFE wrapper provided.
- `clientExportOf` — line 222.
- `locatePkgJson` — line 970; `nearestPackage` — line 1007. Package discovery requires `dsh.client.platform === 'web'` and `exports['./client']`; `exports['./package.json']` is kept for older resolution paths.
- Every package registers exactly one factory through `window.__ModuleLoader__.load({ id, factory })`; synchronous `require()` only resolves platform seeds and registered package factories — never sibling files in the same package.

## Plugin manifest

- `package.json`: `exports` has `"."`, `"./client"`, `"./package.json"`; `dsh.bundle.patch` points at `cordis.patch.yml`; `dsh.client = { platform: "web", inject: ["@deepseek-ai/dsh-client-ui-theme"] }`.
- `dsh.client.inject` lists client *module* package ids whose bundles must arrive first.
- The factory's returned `inject: ['theme']` lists cordis *service* names (apply waits for them).
- `cordis.patch.yml` inserts one row with `id` and `name` equal to the package name; no trailing comments on those lines.

## Verification commands

```bash
node scripts/verify-theme-plugin.mjs /path/to/plugin    # self-contained, runs the real client bundle
node scripts/mutation-test.mjs                          # 14 injected bugs must all turn the verifier red
node scripts/preview-palette.mjs                        # writes palette-preview.html
```

`verify-theme-plugin.mjs` locates the DSH styles via `$DSH_THEME_STYLES` or standard install paths; on Desktop read the CSS from `app.asar` with `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE"`.

## Install

- Web: `dsh plugin --profile web add link:/abs/path/to/plugin`; profile dir `$DSH_HOME/profiles/web`; the command appends the package to `dsh.profile.bundles`. Restart the `dsh web` process.
- Desktop: profile dir `$DSH_HOME/profiles/desktop`; managed by Desktop's bundled runtime/CLI or the plugin manager UI. Fully quit and relaunch the Desktop app.
- Enable/disable is the plugin manager switch; disabling removes the override layer and `ThemePresenter` retracts the variables it wrote.
