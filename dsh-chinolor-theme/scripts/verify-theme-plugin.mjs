#!/usr/bin/env node
/**
 * verify-theme-plugin.mjs — contract checks for a DSH colour-scheme plugin.
 *
 * Everything here is asserted against *evidence*, never against an assumption
 * about how DSH works:
 *   - the module/registration contract is exercised by running the real client
 *     bundle in a VM with a stubbed `__ModuleLoader__` and a stubbed client
 *     context, then inspecting what it actually registered and installed;
 *   - the token contract is checked against the DSH installation's own
 *     `design-platform.css` / `base.css` / `shiki.css`, resolving `var()` and
 *     `color-mix()` chains exactly the way the browser will.
 *
 * Two failure modes from the field that this file exists to catch:
 *   - a local harness more permissive than DSH (loading every file instead of
 *     only the declared entry, or parsing the bundle alone instead of
 *     concatenated with its neighbours) hides the real limits;
 *   - asserting on the wrong value shape (an object where DSH expects a
 *     string) makes the test and the implementation wrong together.
 *
 * Usage: node scripts/verify-theme-plugin.mjs <plugin-dir> [--verbose]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const PKG_DIR = resolve(args.find(arg => !arg.startsWith('--')) ?? '.')
const PKG_JSON = join(PKG_DIR, 'package.json')

/* ---------------------------------------------------------------- reporting */

const results = []
let failed = 0

/**
 * Record one check.
 * @param ok - whether the check passed.
 * @param label - human-readable check name.
 * @param detail - evidence or failure explanation.
 * @param ref - skill section this check enforces, e.g. "§2.1".
 */
function check(ok, label, detail = '', ref = '') {
  if (!ok) failed += 1
  results.push({ ok, label })
  const suffix = ref === '' ? '' : `  [SKILL ${ref}]`
  const tail = detail === '' ? '' : `\n         ${detail}`
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${suffix}${ok && !verbose ? '' : tail}`)
}

/** Record an observation that is not pass/fail. */
function info(label, detail = '') {
  console.log(`INFO  ${label}${detail === '' ? '' : `\n         ${detail}`}`)
}

function fatal(message) {
  console.error(`\nFATAL ${message}`)
  process.exit(2)
}

/* ----------------------------------------------------------- DSH token source */

/**
 * Locate the installed ui-theme stylesheets: the authority for token names,
 * scheme assignment, and which surfaces DSH paints opaque.
 * @returns the styles directory.
 */
function findDshStyles() {
  const candidates = []
  if (process.env.DSH_THEME_STYLES) candidates.push(process.env.DSH_THEME_STYLES)
  candidates.push(
    '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles',
    '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles',
  )
  for (const base of ['/usr/lib/node_modules', '/usr/local/lib/node_modules']) {
    const dsh = join(base, '@deepseek-ai/dsh/node_modules/@deepseek-ai')
    if (!existsSync(dsh)) continue
    for (const entry of readdirSync(dsh)) {
      if (entry.startsWith('dsh-client-ui-theme')) {
        candidates.push(join(dsh, entry, 'src/styles'), join(dsh, entry, 'lib/styles'))
      }
    }
  }
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'design-platform.css'))) return candidate
  }
  fatal('cannot find the DSH ui-theme stylesheets. Set DSH_THEME_STYLES to the directory '
    + 'holding design-platform.css (asserting against the real declarations is the point).')
}

/**
 * Parse `--name: value` declarations out of the DSH sheets, split by scheme.
 * Platform-conditional blocks (`html[data-platform=…]`) are skipped: they
 * describe one OS shell's special cases, not the base palette.
 * @param css - concatenated stylesheet text.
 */
function parseDeclarations(css) {
  const light = new Map()
  const dark = new Map()
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const block = /([^{}]+)\{([^{}]*)\}/g
  let match
  while ((match = block.exec(source)) !== null) {
    const selector = match[1].trim()
    if (selector.includes('data-platform')) continue
    const isDark = selector.includes('data-ds-dark-theme')
    const target = isDark ? dark : light
    const decl = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g
    let entry
    while ((entry = decl.exec(match[2])) !== null) target.set(entry[1], entry[2].trim())
  }
  return { light, dark }
}

const STYLE_DIR = findDshStyles()
const declarations = (() => {
  const merged = { light: new Map(), dark: new Map() }
  for (const file of ['base.css', 'design-platform.css', 'shiki.css']) {
    const path = join(STYLE_DIR, file)
    if (!existsSync(path)) continue
    const parsed = parseDeclarations(readFileSync(path, 'utf8'))
    for (const name of parsed.light.keys()) merged.light.set(name, parsed.light.get(name))
    for (const name of parsed.dark.keys()) merged.dark.set(name, parsed.dark.get(name))
  }
  return merged
})()

/** Declaration effective in one scheme (dark falls back to the shared declarations). */
function declared(name, mode) {
  const scoped = mode === 'dark' ? declarations.dark : declarations.light
  return scoped.get(name) ?? declarations.light.get(name)
}

/* --------------------------------------------------------------- CSS colours */

/** Split on commas that are not nested inside parentheses. */
function splitTopLevel(text) {
  const parts = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else current += char
  }
  if (current.trim() !== '') parts.push(current.trim())
  return parts
}

function channel(token) {
  const value = token.trim()
  if (value.endsWith('%')) return (Number.parseFloat(value) / 100) * 255
  return Number.parseFloat(value)
}

function alphaChannel(token) {
  const value = token.trim()
  if (value === '') return 1
  if (value.endsWith('%')) return Number.parseFloat(value) / 100
  return Number.parseFloat(value)
}

/**
 * Parse a CSS colour into { r, g, b, a } (channels 0-255, alpha 0-1).
 * Supports hex (3/4/6/8), rgb()/rgba() with commas or spaces plus `/`, the
 * `transparent` keyword, and `color-mix(in srgb, …)`.
 * @returns the colour, or null when the value is not a colour this script reads.
 */
function parseColor(input) {
  if (typeof input !== 'string') return null
  const value = input.trim()
  if (value === '') return null
  if (/^transparent$/i.test(value)) return { r: 0, g: 0, b: 0, a: 0 }

  const hex = /^#([0-9a-fA-F]{3,8})$/.exec(value)
  if (hex !== null) {
    const digits = hex[1]
    const expand = (pair) => (pair.length === 1 ? pair + pair : pair)
    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b, a] = [...digits].map(expand)
      return {
        r: Number.parseInt(r, 16),
        g: Number.parseInt(g, 16),
        b: Number.parseInt(b, 16),
        a: a === undefined ? 1 : Number.parseInt(a, 16) / 255,
      }
    }
    if (digits.length === 6 || digits.length === 8) {
      return {
        r: Number.parseInt(digits.slice(0, 2), 16),
        g: Number.parseInt(digits.slice(2, 4), 16),
        b: Number.parseInt(digits.slice(4, 6), 16),
        a: digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1,
      }
    }
    return null
  }

  const rgb = /^rgba?\(([^)]*)\)$/i.exec(value)
  if (rgb !== null) {
    const [channels, alpha] = rgb[1].split('/')
    const parsed = channels.trim().split(/[\s,]+/).filter(Boolean)
    if (parsed.length < 3) return null
    const [r, g, b] = parsed.slice(0, 3).map(channel)
    const inlineAlpha = parsed[3]
    return {
      r,
      g,
      b,
      a: alpha !== undefined ? alphaChannel(alpha) : inlineAlpha !== undefined ? alphaChannel(inlineAlpha) : 1,
    }
  }

  const mix = /^color-mix\(([\s\S]*)\)$/i.exec(value)
  if (mix !== null) {
    const parts = splitTopLevel(mix[1])
    const operands = parts.filter(part => !/^in\s+/i.test(part))
    if (operands.length !== 2) return null
    const read = (operand) => {
      const percent = /([\d.]+)%\s*$/.exec(operand)
      const colour = percent === null ? operand : operand.slice(0, percent.index).trim()
      return { colour: parseColor(colour), weight: percent === null ? null : Number.parseFloat(percent[1]) }
    }
    const left = read(operands[0])
    const right = read(operands[1])
    if (left.colour === null || right.colour === null) return null
    let leftWeight = left.weight
    let rightWeight = right.weight
    if (leftWeight === null && rightWeight === null) {
      leftWeight = 50
      rightWeight = 50
    } else if (leftWeight === null) leftWeight = 100 - rightWeight
    else if (rightWeight === null) rightWeight = 100 - leftWeight
    const total = leftWeight + rightWeight
    if (total === 0) return null
    const mixChannel = (a, b) => (a * leftWeight + b * rightWeight) / total
    return {
      r: mixChannel(left.colour.r, right.colour.r),
      g: mixChannel(left.colour.g, right.colour.g),
      b: mixChannel(left.colour.b, right.colour.b),
      a: mixChannel(left.colour.a, right.colour.a),
    }
  }

  return null
}

/**
 * Resolve one token to a colour-ish string the way the cascade will: an
 * override layer wins, otherwise the stylesheet declaration with `var()`
 * references substituted (per scheme).
 * @param name - custom property name.
 * @param mode - "light" or "dark".
 * @param overrides - token-name → { light, dark }, or null for the DSH baseline.
 * @param seen - cycle guard.
 * @returns the resolved value text, or undefined when no declaration exists.
 */
function resolveToken(name, mode, overrides, seen = new Set()) {
  if (overrides !== null && Object.hasOwn(overrides, name)) return overrides[name][mode]
  if (seen.has(name)) return undefined
  const raw = declared(name, mode)
  if (raw === undefined) return undefined
  const next = new Set(seen).add(name)
  return raw.replace(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/gi, (_, reference, fallback) => {
    const resolved = resolveToken(reference, mode, overrides, next)
    return resolved ?? fallback ?? ''
  })
}

/** Resolve a token straight to a parsed colour. */
function resolveColor(name, mode, overrides) {
  const value = resolveToken(name, mode, overrides)
  return value === undefined ? null : parseColor(value)
}

function relativeLuminance(colour) {
  const linear = (value) => {
    const channelValue = value / 255
    return channelValue <= 0.04045 ? channelValue / 12.92 : ((channelValue + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(colour.r) + 0.7152 * linear(colour.g) + 0.0722 * linear(colour.b)
}

const OPAQUE = 0.999

/* ------------------------------------------------------------- the checks */

console.log(`\nverify-theme-plugin — ${PKG_DIR}`)
console.log(`DSH token source: ${STYLE_DIR}\n`)

if (!existsSync(PKG_JSON)) fatal(`no package.json in ${PKG_DIR}`)
const pkg = JSON.parse(readFileSync(PKG_JSON, 'utf8'))

check(typeof pkg.name === 'string' && pkg.name.length > 0, 'package declares a name', pkg.name ?? '(missing)')
check(pkg.exports?.['.'] !== undefined, 'exports["."] points at the host half', JSON.stringify(pkg.exports?.['.'] ?? null), '§2.1')

const clientExport = pkg.exports?.['./client']
const clientRel = typeof clientExport === 'string'
  ? clientExport
  : clientExport?.default ?? clientExport?.import ?? clientExport?.require
check(typeof clientRel === 'string', 'exports["./client"] is a string path', JSON.stringify(clientExport ?? null), '§2.1')
check(pkg.exports?.['./package.json'] !== undefined,
  'exports["./package.json"] is exported (host package discovery)', JSON.stringify(pkg.exports?.['./package.json'] ?? null), '§2.1')

const clientPath = typeof clientRel === 'string' ? join(PKG_DIR, clientRel) : null
check(clientPath !== null && existsSync(clientPath), 'the declared client bundle exists', clientPath ?? '(none)', '§2.1')

const patchRel = pkg.dsh?.bundle?.patch
const patchPath = typeof patchRel === 'string' ? join(PKG_DIR, patchRel) : null
check(typeof patchRel === 'string' && patchPath !== null && existsSync(patchPath),
  'dsh.bundle.patch is declared and present', String(patchRel ?? '(missing)'), '§2.1')

if (patchPath !== null && existsSync(patchPath)) {
  const patch = readFileSync(patchPath, 'utf8')
  const rows = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$([^\n]*)$/gm)]
  const row = rows.find(match => match[1] === pkg.name) ?? rows[0]
  check(row !== undefined && row[1] === pkg.name,
    'the bundle patch inserts a row named after the package', row === undefined ? 'no `- id:` row found' : `id: ${row[1]}`, '§7')
  check(row !== undefined && row[2].trim() === '',
    'the patch row lines carry no trailing comments (market pre-flight regex)', JSON.stringify(row?.[2] ?? ''), '§7')
  const nameLine = new RegExp(`^\\s*name:\\s*['"]?${pkg.name}['"]?\\s*$`, 'm')
  check(nameLine.test(patch), 'the patch row mounts the package name', '', '§2.1')
}

check(pkg.dsh?.client?.platform === 'web', 'dsh.client.platform is "web"', String(pkg.dsh?.client?.platform ?? '(missing)'), '§2.1')

const clientDir = clientPath === null ? null : dirname(clientPath)
if (clientDir !== null && existsSync(clientDir)) {
  const siblings = readdirSync(clientDir).filter(entry => entry.endsWith('.js') && statSync(join(clientDir, entry)).isFile())
  check(siblings.length === 1, 'the client half is a single module file (one factory per package)', `found: ${siblings.join(', ') || '(none)'}`, '§2.1')
}

const hostEntry = pkg.exports?.['.']
if (typeof hostEntry === 'string' && existsSync(join(PKG_DIR, hostEntry))) {
  try {
    const host = await import(pathToFileURL(join(PKG_DIR, hostEntry)).href)
    check(typeof host.apply === 'function', 'the host half is a valid cordis plugin (has apply)', '', '§2.1')
  } catch (error) {
    check(false, 'the host half imports cleanly', String(error), '§2.1')
  }
}

const clientSource = existsSync(clientPath) ? readFileSync(clientPath, 'utf8') : ''

/* Registration: run the real bundle, then inspect what it did. */
const registrations = []
const logged = []
const sandboxConsole = {
  info: (...parts) => logged.push(['info', parts.join(' ')]),
  warn: (...parts) => logged.push(['warn', parts.join(' ')]),
  error: (...parts) => logged.push(['error', parts.join(' ')]),
  debug: (...parts) => logged.push(['debug', parts.join(' ')]),
  log: (...parts) => logged.push(['log', parts.join(' ')]),
}
const sandbox = {
  window: { __ModuleLoader__: { load: (registration) => { registrations.push(registration) } } },
  console: sandboxConsole,
  globalThis: undefined,
}
sandbox.globalThis = sandbox

let executed = true
try {
  new vm.Script(clientSource, { filename: clientRel ?? 'client.js' }).runInNewContext(sandbox)
} catch (error) {
  executed = false
  check(false, 'the client bundle executes in a bare browser-like scope', String(error), '§2.2')
}

check(executed && registrations.length === 1,
  'exactly one __ModuleLoader__.load registration', `registrations: ${registrations.length}`, '§2.1/§2.2')
check(executed && registrations[0]?.id === pkg.name,
  'the registration id equals the package name', String(registrations[0]?.id ?? '(none)'), '§2.1')
check(executed && typeof registrations[0]?.factory === 'function', 'the registration carries a factory', '', '§2.1')

const requireCalls = [...clientSource.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)['"`]/g)].map(match => match[1])
check(requireCalls.length === 0,
  'the client half requires no modules (the module table holds one factory per package)',
  requireCalls.length === 0 ? '' : `require() calls: ${requireCalls.join(', ')}`, '§2.1')
check(!/\b(?:^|[^\w$.])export\s+(?:default|const|function|class|\{)/m.test(clientSource.replace(/\/\*[\s\S]*?\*\//g, '')),
  'the client half is a classic script (no ESM export syntax)', '', '§2.2')

/* The concatenation test: the host appends every bundle into one <script>. */
const COLLIDING_NEIGHBOUR = [
  "const ID = 'neighbour-package'",
  "const LOG = '[neighbour]'",
  "const PREFIX = ''",
  "const LIGHT = {}",
  "const DARK = {}",
  "const TOKENS = {}",
  "const EIGHT_DIGIT_HEX = /x/",
  'function buildOverrides() { return {} }',
  'function apply() {}',
  'function factory() {}',
].join('\n')

try {
  new vm.Script(clientSource, { filename: 'standalone.js' })
  check(true, 'the client bundle parses standalone', '', '§2.2')
} catch (error) {
  check(false, 'the client bundle parses standalone', String(error), '§2.2')
}

try {
  new vm.Script(`${COLLIDING_NEIGHBOUR}\n;\n${clientSource}`, { filename: 'combo.js' })
  check(true, 'the client bundle parses after a neighbour declaring the same top-level names (IIFE wrapping)', '', '§2.2')
} catch (error) {
  check(false, 'the client bundle parses after a neighbour declaring the same top-level names (IIFE wrapping)', String(error), '§2.2')
}

/* Apply: run the plugin body against a stub context and inspect the layer. */
let plugin = null
try {
  plugin = registrations[0].factory()
} catch (error) {
  check(false, 'the factory returns a plugin object', String(error), '§2.3')
}

check(plugin !== null && typeof plugin.apply === 'function', 'the factory returns an object with apply', '', '§2.3')
check(plugin !== null && Array.isArray(plugin.inject) && plugin.inject.includes('theme'),
  'the plugin injects the "theme" service', JSON.stringify(plugin?.inject ?? null), '§2.3')

const layerDisposer = () => {}
let installed = null
const effectDisposers = []
const context = {
  theme: {
    overrideTokens(source, tokens) {
      installed = { source, tokens }
      return layerDisposer
    },
  },
  effect(execute, label) {
    effectDisposers.push({ label, disposer: execute() })
    return () => {}
  },
}

if (plugin !== null && typeof plugin.apply === 'function') {
  try {
    plugin.apply(context)
    check(true, 'apply runs without throwing against the theme service', '', '§2.3')
  } catch (error) {
    check(false, 'apply runs without throwing against the theme service', String(error), '§2.3')
  }
}

check(installed !== null && installed.source === pkg.name,
  'apply stacks its override layer under the package name', String(installed?.source ?? '(no layer)'), '§2.3')

const overrides = installed?.tokens ?? {}
const overrideNames = Object.keys(overrides)
check(overrideNames.length > 0, 'the layer is not empty', `tokens: ${overrideNames.length}`, '§3')

const shapeProblems = overrideNames.filter((name) => {
  const value = overrides[name]
  return typeof value !== 'object' || value === null
    || typeof value.light !== 'string' || typeof value.dark !== 'string'
})
check(shapeProblems.length === 0,
  'every token is a { light, dark } pair of strings (ThemeTokenOverrides, not a bare string)',
  shapeProblems.slice(0, 5).join(', '), '§4.1')

const badValues = overrideNames.filter((name) => {
  const { light, dark } = overrides[name]
  return /\[object Object\]/.test(light) || /\[object Object\]/.test(dark)
})
check(badValues.length === 0, 'no token value stringifies an object', badValues.slice(0, 5).join(', '), '§4.1')

const alphaHex = overrideNames.filter((name) => /#[0-9a-fA-F]{8}(?![0-9a-fA-F])/.test(overrides[name].light)
  || /#[0-9a-fA-F]{8}(?![0-9a-fA-F])/.test(overrides[name].dark))
check(alphaHex.length === 0,
  'no 8-digit hex (the trailing byte is alpha and makes surfaces translucent)',
  alphaHex.slice(0, 5).join(', '), '§4.2')

const unparsable = overrideNames.filter((name) => parseColor(overrides[name].light) === null || parseColor(overrides[name].dark) === null)
check(unparsable.length === 0, 'every token value parses as a CSS colour',
  unparsable.slice(0, 5).map(name => `${name}: ${overrides[name].light} / ${overrides[name].dark}`).join(', '), '§4')

const unknown = overrideNames.filter(name => declared(name, 'light') === undefined && declared(name, 'dark') === undefined)
check(unknown.length === 0, 'every overridden token is declared by this DSH installation (typo guard)',
  unknown.slice(0, 8).join(', '), '§6')

/* Cleanup: cordis only runs the function an effect *returns*. */
check(effectDisposers.length === 1 && effectDisposers[0].disposer === layerDisposer,
  'activation returns the layer disposer through ctx.effect (the only hook cordis runs on disable)',
  effectDisposers.length === 1 ? '' : `effects: ${effectDisposers.length}`, '§5')
check(!/ctx\.on\s*\(\s*['"]dispose/.test(clientSource.replace(/\/\*[\s\S]*?\*\//g, '')),
  'activation does not rely on ctx.on("dispose") for cleanup', '', '§5')
check(!/slots/.test(clientSource.replace(/\/\*[\s\S]*?\*\//g, '')),
  'the plugin registers no settings row (the plugin switch is the control)', '', '§0')

/* Opacity: a surface DSH paints opaque must stay opaque. */
const translucentWhereOpaque = []
for (const name of overrideNames) {
  for (const mode of ['light', 'dark']) {
    const theirs = resolveColor(name, mode, null)
    const mine = resolveColor(name, mode, overrides)
    if (theirs === null || mine === null) continue
    if (theirs.a >= OPAQUE && mine.a < OPAQUE) translucentWhereOpaque.push(`${name} (${mode}): ${overrides[name][mode]}`)
  }
}
check(translucentWhereOpaque.length === 0,
  'no opaque DSH token is overridden with a translucent value',
  translucentWhereOpaque.slice(0, 6).join(', '), '§4.2')

const MANDATORY_SURFACES = [
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-bg-module-platform',
  '--dsw-alias-bg-document-preview',
  '--dsw-specific-sidebar-fill',
]
const MANDATORY_TEXT = [
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-caption',
]

const notOpaque = []
const notThemed = []
const unreadableText = []
for (const name of [...MANDATORY_SURFACES, ...MANDATORY_TEXT]) {
  for (const mode of ['light', 'dark']) {
    const mine = resolveColor(name, mode, overrides)
    const theirs = resolveColor(name, mode, null)
    if (mine === null) {
      notThemed.push(`${name} (${mode}): not resolvable`)
      continue
    }
    if (MANDATORY_SURFACES.includes(name) && mine.a < OPAQUE) notOpaque.push(`${name} (${mode})`)
    if (theirs !== null && mine.r === theirs.r && mine.g === theirs.g && mine.b === theirs.b) notThemed.push(`${name} (${mode})`)
  }
}

check(notOpaque.length === 0, 'every mandatory surface resolves opaque (no see-through dialogs)', notOpaque.join(', '), '§6')
check(notThemed.length === 0, 'every mandatory surface/ink is actually re-coloured (no residual base palette)', notThemed.join(', '), '§6')

/* Contrast: the ink must stay readable on the surface it sits on. */
for (const [surface, ink] of [
  ['--dsw-alias-bg-base', '--dsw-alias-label-primary'],
  ['--dsw-alias-bg-layer-1', '--dsw-alias-label-secondary'],
]) {
  for (const mode of ['light', 'dark']) {
    const background = resolveColor(surface, mode, overrides)
    const foreground = resolveColor(ink, mode, overrides)
    if (background === null || foreground === null) continue
    const lighter = Math.max(relativeLuminance(background), relativeLuminance(foreground))
    const darker = Math.min(relativeLuminance(background), relativeLuminance(foreground))
    const ratio = (lighter + 0.05) / (darker + 0.05)
    check(ratio >= 4.5, `${mode}: ${ink} on ${surface} reaches 4.5:1`, `ratio ${ratio.toFixed(2)}:1`, '§6')
  }
}

for (const mode of ['light', 'dark']) {
  const base = resolveColor('--dsw-alias-bg-base', mode, overrides)
  if (base === null) continue
  const luminance = relativeLuminance(base)
  check(mode === 'light' ? luminance > 0.5 : luminance < 0.2,
    `${mode}: the base surface is the ${mode === 'light' ? 'light' : 'dark'} palette`,
    `luminance ${luminance.toFixed(3)}`, '§1')
}

/* Coverage: how much of DSH's own token set the layer moves. */
const allNames = new Set([...declarations.light.keys(), ...declarations.dark.keys()])
const dswNames = [...allNames].filter(name => name.startsWith('--dsw-'))
const residual = []
for (const name of dswNames) {
  for (const mode of ['light', 'dark']) {
    const theirs = resolveColor(name, mode, null)
    const mine = resolveColor(name, mode, overrides)
    if (theirs === null || mine === null) continue
    if (theirs.r === mine.r && theirs.g === mine.g && theirs.b === mine.b && theirs.a === mine.a) residual.push(`${name} (${mode})`)
  }
}
const uniqueResidual = [...new Set(residual.map(entry => entry.replace(/ \((?:light|dark)\)$/, '')))]
info(`coverage: ${dswNames.length} --dsw-* tokens declared; ${dswNames.length - uniqueResidual.length} follow the palette`)
if (uniqueResidual.length > 0) info(`left on DSH's values (${uniqueResidual.length}): ${uniqueResidual.slice(0, 24).join(', ')}${uniqueResidual.length > 24 ? ', …' : ''}`)

/* Report what the plugin logged, so a silent drop is visible. */
for (const [level, message] of logged) {
  if (level === 'info' || level === 'debug' || level === 'log') info(`plugin log: ${message}`)
  else check(false, `the plugin logged an error during activation`, message, '§8.4')
}

const failedChecks = results.filter(entry => !entry.ok)
console.log(`\n${results.length - failed} passed, ${failed} failed`)
if (failed > 0) {
  console.log('\nFailed:')
  for (const entry of failedChecks) console.log(`  - ${entry.label}`)
}
process.exit(failed > 0 ? 1 : 0)
