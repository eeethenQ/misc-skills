#!/usr/bin/env node
/**
 * mutation-test.mjs — prove verify-theme-plugin.mjs fails when the plugin is wrong.
 *
 * A verifier that passes against the bug it was written for is worthless: the
 * usual failure is a harness more permissive than the real runtime, where the
 * implementation and the test are wrong together. This script injects each bug
 * that was actually hit while porting a theme onto DSH, plus the structural
 * mistakes this contract punishes, and asserts that at least one check turns
 * red for every one of them.
 *
 * Usage: node scripts/mutation-test.mjs
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const ROOT = new URL('..', import.meta.url).pathname
const VERIFIER = join(ROOT, 'scripts/verify-theme-plugin.mjs')

/** Replace a required occurrence, so a stale mutation cannot silently no-op. */
function replace(file, from, to, edits) {
  const current = edits.get(file)
  if (!current.includes(from)) throw new Error(`mutation anchor not found in ${file}: ${from}`)
  edits.set(file, current.replace(from, to))
}

const mutations = [
  {
    name: 'top-level declaration leaks into the combo script',
    expect: 'IIFE wrapping',
    apply(edits) {
      const client = edits.get('client/index.js')
      edits.set('client/index.js', `${client}\nconst ID = 'leaked-from-another-package'\n`)
    },
  },
  {
    name: 'client bundle is not IIFE-wrapped (raw top-level body)',
    expect: 'parses',
    apply(edits) {
      const client = edits.get('client/index.js')
      edits.set('client/index.js', client
        .replace(/^;\(\(\) => \{$/m, '')
        .replace(/\}\)\(\)\s*$/, ''))
    },
  },
  {
    name: '8-digit hex colour (trailing alpha byte)',
    expect: '8-digit hex',
    apply(edits) {
      replace('client/index.js', "'--dsw-alias-bg-layer-1': '#fbf8f3'", "'--dsw-alias-bg-layer-1': '#3137333d'", edits)
    },
  },
  {
    name: 'surface overridden with a translucent colour',
    expect: 'translucent',
    apply(edits) {
      replace('client/index.js', "'--dsw-specific-sidebar-fill': '#eee8e0'", "'--dsw-specific-sidebar-fill': 'rgb(238 232 224 / 24%)'", edits)
    },
  },
  {
    name: 'token value is a bare string instead of a { light, dark } pair',
    expect: '{ light, dark } pair',
    apply(edits) {
      replace('client/index.js', "'--shiki-token-link': '#1781b5',", "'--shiki-token-link': '#1781b5' as unknown as { light: string; dark: string },", edits)
      // Keep it valid JS: strip the type cast the line above would need.
      edits.set('client/index.js', edits.get('client/index.js').replace("'#1781b5' as unknown as { light: string; dark: string }", "'#1781b5'"))
      replace('client/index.js', "tokens[name] = { light, dark }", "tokens[name] = (name === '--shiki-token-link' ? '#1781b5' : { light, dark })", edits)
    },
  },
  {
    name: 'cleanup uses ctx.on("dispose") instead of the effect disposer',
    expect: 'layer disposer',
    apply(edits) {
      replace('client/index.js',
        'ctx.effect(() => theme.overrideTokens(ID, tokens), `${ID}: Chinolor token layer`)',
        'ctx.on(\'dispose\', () => {})\n    theme.overrideTokens(ID, tokens)', edits)
    },
  },
  {
    name: 'extra client module file required synchronously',
    expect: 'single module file',
    apply(edits) {
      edits.set('client/tokens.js', 'export const tokens = {}\n')
      replace('client/index.js', 'function buildOverrides() {', "require('./tokens.js')\n  function buildOverrides() {", edits)
    },
  },
  {
    name: 'exports["./package.json"] missing (host discovery blocked)',
    expect: './package.json',
    apply(edits) {
      edits.set('package.json', JSON.stringify({
        ...JSON.parse(edits.get('package.json')),
        exports: { '.': './index.js', './client': './client/index.js' },
      }, null, 2))
    },
  },
  {
    name: 'registration id does not match the package name',
    expect: 'registration id equals the package name',
    apply(edits) {
      replace('client/index.js', '    id: ID,', "    id: 'chinolor',", edits)
    },
  },
  {
    name: 'a token name DSH never declares (typo)',
    expect: 'typo guard',
    apply(edits) {
      replace('client/index.js', "'--dsw-alias-bg-layer-1': '#fbf8f3',", "'--dsw-alias-bg-layer-1': '#fbf8f3',\n    '--dsw-alias-bg-layer-9': '#fbf8f3',", edits)
    },
  },
  {
    name: 'light and dark palettes swapped',
    expect: 'is the light palette',
    apply(edits) {
      replace('client/index.js', "'--dsw-alias-bg-layer-1': '#fbf8f3',", "'--dsw-alias-bg-layer-1': '#363433',", edits)
      replace('client/index.js', "'--dsw-alias-bg-layer-1': '#363433',\n    '--dsw-alias-bg-layer-2': '#3d3f3b'", "'--dsw-alias-bg-layer-1': '#363433',\n    '--dsw-alias-bg-layer-2': '#3d3f3b'", edits)
      replace('client/index.js', "'--dsw-static-neutral-bluish-00': '#f8f4ed',\n    '--dsw-static-neutral-bluish-50': '#f5f1ea'", "'--dsw-static-neutral-bluish-00': '#1e201f',\n    '--dsw-static-neutral-bluish-50': '#f5f1ea'", edits)
    },
  },
  {
    name: 'host half is not a cordis plugin',
    expect: 'valid cordis plugin',
    apply(edits) {
      edits.set('index.js', "export const name = 'dsh-chinolor-theme'\n")
    },
  },
  {
    name: 'plugin registers a settings row',
    expect: 'no settings row',
    apply(edits) {
      replace('client/index.js', 'console.info(', 'ctx.slots.register({ name: \'settings.general.item\' })\n    console.info(', edits)
    },
  },
  {
    name: 'mandatory surface left on the base palette',
    expect: 'residual base palette',
    apply(edits) {
      replace('client/index.js', "    '--dsw-specific-sidebar-fill': '#eee8e0',\n", '', edits)
      replace('client/index.js', "    '--dsw-static-neutral-bluish-50': '#f5f1ea',\n", '', edits)
    },
  },
]

let failures = 0
for (const mutation of mutations) {
  const dir = mkdtempSync(join(tmpdir(), 'chinolor-mutation-'))
  try {
    cpSync(ROOT, dir, { recursive: true })
    const edits = new Map()
    for (const file of ['client/index.js', 'package.json', 'index.js']) {
      edits.set(file, readFileSync(join(dir, file), 'utf8'))
    }
    mutation.apply(edits)
    for (const [file, content] of edits) writeFileSync(join(dir, file), content)

    let caught = false
    let output = ''
    try {
      execFileSync(process.execPath, [VERIFIER, dir], { encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      caught = true
      output = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
    const named = output.includes(mutation.expect)
    const ok = caught && named
    if (!ok) failures += 1
    console.log(`${ok ? 'CAUGHT' : 'MISSED'}  ${mutation.name}${ok ? '' : `  (expected a failure mentioning "${mutation.expect}")`}`)
    if (!ok && output !== '') console.log(output.split('\n').filter(line => line.startsWith('FAIL')).slice(0, 4).join('\n'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(`\n${mutations.length - failures}/${mutations.length} mutations caught`)
process.exit(failures > 0 ? 1 : 0)
