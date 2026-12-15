#!/usr/bin/env node
/**
 * preview-palette.mjs — render the palette the plugin installs, without DSH.
 *
 * Runs the real client bundle in a VM to collect the override layer, resolves
 * every `var()` against the installed DSH stylesheets, then writes an HTML page
 * whose panes carry the resolved values as inline custom properties. The mock
 * chrome on that page is styled with the *actual* `--dsw-*` token names, so the
 * preview shows the same cascade the app will apply — handy when the app itself
 * cannot be driven from here.
 *
 * Usage: node scripts/preview-palette.mjs [--out palette-preview.html] [--json]
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import vm from 'node:vm'

const argv = process.argv.slice(2)
const ROOT = new URL('..', import.meta.url).pathname
const outIndex = argv.indexOf('--out')
const OUT = resolve(outIndex === -1 ? join(ROOT, 'palette-preview.html') : argv[outIndex + 1])
const asJson = argv.includes('--json')

/* Collect the override layer by running the plugin's own registration path. */
const registrations = []
const sandbox = {
  window: { __ModuleLoader__: { load: registration => registrations.push(registration) } },
  console: { info() {}, warn() {}, error() {}, debug() {}, log() {} },
}
new vm.Script(readFileSync(join(ROOT, 'client/index.js'), 'utf8')).runInNewContext(sandbox)
let installed = null
const plugin = registrations[0].factory()
plugin.apply({
  theme: { overrideTokens(source, tokens) { installed = tokens; return () => {} } },
  effect(execute) { execute(); return () => {} },
})
const overrides = installed ?? {}

/* Locate and parse the DSH declarations (same shape the verifier asserts on). */
function findStyles() {
  const candidates = [
    process.env.DSH_THEME_STYLES,
    '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles',
    '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles',
  ].filter(Boolean)
  for (const candidate of candidates) if (existsSync(join(candidate, 'design-platform.css'))) return candidate
  throw new Error('cannot find the DSH ui-theme stylesheets; set DSH_THEME_STYLES')
}

const STYLES = findStyles()
const declarations = { light: new Map(), dark: new Map() }
for (const file of ['base.css', 'design-platform.css', 'shiki.css']) {
  const path = join(STYLES, file)
  if (!existsSync(path)) continue
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (block[1].includes('data-platform')) continue
    const target = block[1].includes('data-ds-dark-theme') ? declarations.dark : declarations.light
    for (const decl of block[2].matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) target.set(decl[1], decl[2].trim())
  }
}

function declared(name, mode) {
  return (mode === 'dark' ? declarations.dark : declarations.light).get(name) ?? declarations.light.get(name)
}

function resolveToken(name, mode, seen = new Set()) {
  if (Object.hasOwn(overrides, name)) return overrides[name][mode]
  if (seen.has(name)) return undefined
  const raw = declared(name, mode)
  if (raw === undefined) return undefined
  const next = new Set(seen).add(name)
  return raw.replace(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/gi, (_, reference, fallback) => {
    const value = resolveToken(reference, mode, next)
    return value ?? fallback ?? ''
  })
}

/**
 * Every token the app can see, resolved per scheme: DSH's complete declaration
 * set plus the layer's own names, so derived tokens (bg-base, label-primary, …)
 * show what they will actually paint.
 */
const ALL_NAMES = [...new Set([
  ...declarations.light.keys(),
  ...declarations.dark.keys(),
  ...Object.keys(overrides),
])]

function resolvedPane(mode) {
  const out = {}
  for (const name of ALL_NAMES) {
    const value = resolveToken(name, mode)
    if (value !== undefined && value !== '') out[name] = value
  }
  return out
}

const panes = { light: resolvedPane('light'), dark: resolvedPane('dark') }

/* Terminal readout, so the numbers can be checked without a browser. */
const READOUT = [
  '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-layer-3',
  '--dsw-specific-sidebar-fill', '--dsw-alias-bg-module-platform', '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary', '--dsw-alias-brand-primary',
  '--dsw-alias-state-error-primary', '--dsw-alias-state-success-primary', '--shiki-token-keyword',
  '--shiki-token-string', '--shiki-token-function', '--shiki-token-comment',
]

if (asJson) {
  console.log(JSON.stringify({ light: panes.light, dark: panes.dark }, null, 2))
} else {
  console.log(`\nresolved palette — ${Object.keys(panes.light).length} tokens per scheme\n`)
  const pad = Math.max(...READOUT.map(name => name.length))
  for (const label of ['light', 'dark']) {
    console.log(`  ${label}:`)
    for (const name of READOUT) console.log(`    ${name.padEnd(pad)}  ${panes[label][name] ?? '(undeclared)'}`)
    console.log('')
  }
}

/* Unresolvable at build time (e.g. a future DSH token) — excluded from panes. */
const themedNames = Object.keys(panes.light)
const inlineStyle = mode => themedNames.map(name => `${name}: ${panes[mode][name]};`).join(' ')

const SWATCH_GROUPS = [
  ['Surfaces', [
    '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-layer-3',
    '--dsw-alias-bg-overlay', '--dsw-alias-bg-module-platform', '--dsw-specific-sidebar-fill',
    '--dsw-alias-bg-document-preview', '--dsw-alias-markdown-code-block', '--dsw-specific-bubble',
  ]],
  ['Ink', [
    '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary',
    '--dsw-alias-label-caption', '--dsw-alias-label-dimmed', '--dsw-alias-link',
  ]],
  ['States', [
    '--dsw-alias-state-error-primary', '--dsw-alias-state-warn-primary', '--dsw-alias-state-warn-label',
    '--dsw-alias-state-success-primary', '--dsw-alias-state-done-primary', '--dsw-alias-state-business-primary',
    '--dsw-alias-chart-messages', '--dsw-alias-chart-tools',
  ]],
  ['Syntax', [
    '--shiki-token-keyword', '--shiki-token-string', '--shiki-token-function', '--shiki-token-constant',
    '--shiki-token-parameter', '--shiki-token-comment', '--shiki-token-punctuation', '--shiki-token-link',
  ]],
]

function swatchGroup(label, names) {
  const cls = label === 'Surfaces' ? ' class="surfaces"' : ''
  const rows = names.map(name => `
      <div class="row">
        <span class="chip" style="background: var(${name})"></span>
        <code>${name}</code>
      </div>`).join('')
  return `<section${cls}><h3>${label}</h3>${rows}</section>`
}

const pane = mode => `
  <div class="pane ${mode}" style="${inlineStyle(mode)}">
    <div class="pane-head">${mode}</div>
    <div class="mock">
      <aside class="mock-sidebar">
        <div class="nav active">Conversation</div>
        <div class="nav">Files</div>
        <div class="nav">Settings</div>
      </aside>
      <main class="mock-main">
        <div class="mock-chat">
          <p class="body">The assistant answers on the paper surface.</p>
          <p class="secondary">Secondary line — timestamps, token counts.</p>
          <p class="tertiary">Tertiary line — hints and metadata.</p>
          <pre class="code"><span class="k">const</span> <span class="f">render</span> = (<span class="p">theme</span>) =&gt; {
  <span class="c">// resolve the palette</span>
  <span class="k">return</span> <span class="s">'chinolor'</span>
}</pre>
          <div class="actions">
            <button class="primary">Primary</button>
            <button class="ghost">Ghost</button>
            <button class="danger">Delete</button>
          </div>
        </div>
        <div class="mock-dialog">
          <div class="dialog-title">Dialog on layer 1</div>
          <div class="dialog-sub">Muted copy inside the raised surface</div>
        </div>
      </main>
    </div>
    <div class="swatches">
      ${SWATCH_GROUPS.map(([label, names]) => swatchGroup(label, names)).join('')}
    </div>
  </div>`

const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>dsh-chinolor-theme — palette preview</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', sans-serif; background: #232624; color: #e4dfd7; }
  header { padding: 20px 24px 8px; }
  header h1 { margin: 0 0 4px; font-size: 18px; font-weight: 600; }
  header p { margin: 0; opacity: .7; font-size: 12px; }
  .panes { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; padding: 18px 24px 28px; }
  @media (max-width: 900px) { .panes { grid-template-columns: 1fr; } }
  .pane { border-radius: 14px; padding: 14px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
  .pane-head { font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: var(--dsw-alias-label-tertiary); margin-bottom: 10px; }
  .mock { display: grid; grid-template-columns: 124px 1fr; gap: 10px; height: 300px; }
  .mock-sidebar { background: var(--dsw-specific-sidebar-fill); border-radius: 10px; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
  .nav { font-size: 12px; padding: 5px 8px; border-radius: 6px; color: var(--dsw-alias-label-secondary); }
  .nav.active { background: var(--dsw-specific-sidebar-nav-item-active); color: var(--dsw-alias-label-primary); }
  .mock-main { background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px; overflow: hidden; }
  .body { margin: 0; color: var(--dsw-alias-label-primary); }
  .secondary { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
  .tertiary { margin: 0; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
  .code { margin: 0; padding: 8px 10px; border-radius: 8px; font: 12px/1.6 'SF Mono', 'JetBrains Mono', Menlo, monospace;
          background: var(--dsw-alias-markdown-code-block); color: var(--shiki-foreground); }
  .code .k { color: var(--shiki-token-keyword); } .code .f { color: var(--shiki-token-function); }
  .code .s { color: var(--shiki-token-string); } .code .c { color: var(--shiki-token-comment); }
  .code .p { color: var(--shiki-token-parameter); }
  .actions { display: flex; gap: 6px; }
  button { font: inherit; font-size: 12px; border-radius: 7px; padding: 5px 12px; border: 1px solid transparent; }
  .primary { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-foreground); }
  .ghost { background: var(--dsw-alias-button-ghost-active-fill); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
  .danger { background: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-label-on-color); }
  .mock-dialog { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l3); border-radius: 10px; padding: 10px 12px; box-shadow: 0 6px 18px rgb(0 0 0 / 12%); }
  .dialog-title { font-weight: 600; font-size: 13px; }
  .dialog-sub { font-size: 12px; color: var(--dsw-alias-label-caption); }
  .swatches { margin-top: 14px; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .swatches .surfaces { background: #8080802e; border-radius: 6px; padding: 6px 8px 8px; margin: -6px -8px 0; }
  .swatches h3 { margin: 0 0 6px; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: var(--dsw-alias-label-tertiary); }
  .row { display: flex; align-items: center; gap: 8px; padding: 1px 0; }
  .chip { width: 16px; height: 16px; border-radius: 4px; flex: none; box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2); }
  .row code { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
  footer { padding: 0 24px 28px; font-size: 11px; opacity: .55; }
</style>
<header>
  <h1>dsh-chinolor-theme</h1>
  <p>Chinolor (iwyvi.chinolor, MIT) mapped onto DeepSeek Harness tokens — ${themedNames.length} per scheme, values resolved from the installed DSH stylesheets.</p>
</header>
<div class="panes">${pane('light')}${pane('dark')}</div>
<footer>Each pane carries the resolved tokens as inline custom properties; the mock chrome above consumes the real --dsw-* names.</footer>
</html>
`

writeFileSync(OUT, html)
console.log(`wrote ${OUT} (${themedNames.length} tokens per scheme)`)
