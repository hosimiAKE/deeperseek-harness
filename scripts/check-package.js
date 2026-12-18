#!/usr/bin/env node
/** Validate the bundle manifest, display resources, and actual npm pack file list. */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const failures = []

function check(condition, message) {
  if (!condition) failures.push(message)
}

function read(relative) {
  return readFileSync(path.join(root, relative), 'utf8')
}

const pkg = JSON.parse(read('package.json'))
check(pkg.name === 'deeperseek-harness', 'package.json name must be deeperseek-harness')
check(typeof pkg.version === 'string' && /^\d+\.\d+\.\d+/.test(pkg.version), 'package.json needs a semver version')
check(pkg.type === 'module', 'package.json must set type=module')
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch must point at ./cordis.patch.yml')
check(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0, 'engines.dsh must declare supported DSH versions')
check(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0, 'runtime dependencies should remain empty')
check(pkg.peerDependencies?.['@deepseek-ai/dsh-fs-exec-host'] === '0.3.0-rc.4' && pkg.peerDependencies?.['@deepseek-ai/dsh-sandbox'] === '0.3.0-rc.4', 'DSH runtime helper peers must pin 0.3.0-rc.4')
check(pkg.exports?.['./icon'] === './icon.svg', 'exports["./icon"] must point at icon.svg')
check(pkg.exports?.['./locale/*.json'] === './locale/*.json', 'locale export is required for display metadata')
check(pkg.exports?.['./client'] === './client.js', 'exports["./client"] must point at client.js')
check(pkg.dsh?.client?.platform === 'web', 'dsh.client.platform must be web')
check(Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-connection'), 'dsh.client.inject must order the Connection client')
check(Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'), 'dsh.client.inject must order the locale client')
check(Array.isArray(pkg.files) && pkg.files.includes('client.js'), 'client.js must ship in files')

const required = [
  'index.js',
  'cordis.patch.yml',
  'src/features/index.js',
  'client.js',
  'src/features/timeline-compact/index.js',
  'src/features/timeline-compact/triggers.js',
  'src/core/settings.js',
  'src/core/settings-bridge.js',
  'src/features/hashline/index.js',
  'src/features/hashline/tools.js',
  'src/hashline/engine.js',
  'src/integrations/dsh-runtime.js',
  'src/core/config.js',
  'src/core/feature-host.js',
  'icon.svg',
  'locale/en.json',
  'locale/zh.json',
  'docs/EXTENDING.md',
  'docs/VERIFICATION.md',
  'README.md',
  'README.en.md',
  'CLAUDE.md',
  'AGENTS.md',
  'LICENSE',
  'examples/feature-template.js',
]
for (const relative of required) {
  check(existsSync(path.join(root, relative)), `missing required file: ${relative}`)
}

for (const locale of ['en.json', 'zh.json']) {
  try {
    const json = JSON.parse(read(`locale/${locale}`))
    check(typeof json.meta?.title === 'string' && json.meta.title.length >= 4, `locale/${locale}: meta.title is missing or too short`)
    check(typeof json.meta?.description === 'string' && json.meta.description.length >= 60, `locale/${locale}: meta.description is missing or too short`)
    if (json.meta?.detail !== undefined) {
      check(typeof json.meta.detail === 'string' && existsSync(path.join(root, json.meta.detail)), `locale/${locale}: meta.detail points at a missing file`)
    }
  } catch (error) {
    failures.push(`locale/${locale} is not valid JSON: ${error.message}`)
  }
}

if (existsSync(path.join(root, 'icon.svg'))) {
  const icon = read('icon.svg')
  const size = statSync(path.join(root, 'icon.svg')).size
  check(size <= 256 * 1024, 'icon.svg exceeds 256 KiB')
  check(/^<svg[\s>]/.test(icon.trim()), 'icon.svg must start with an <svg> element')
  check(icon.includes('viewBox="0 0 36 36"'), 'icon.svg should use the 36x36 plugin icon canvas')
  check(!/<script\b|<foreignObject\b|<style\b|\son[a-z]+\s*=|<image\b/i.test(icon), 'icon.svg contains disallowed active or embedded content')
}

const patch = existsSync(path.join(root, 'cordis.patch.yml')) ? read('cordis.patch.yml') : ''
check(/-\s+insert:/.test(patch), 'cordis.patch.yml must insert the plugin row')
check(/\bid:\s*deeperseek-harness\b/.test(patch), 'cordis.patch.yml must define row id deeperseek-harness')
check(/^\s*name:\s*['"]?deeperseek-harness['"]?\s*$/m.test(patch.replace(/\r/g, '')), 'cordis.patch.yml must load name deeperseek-harness')

for (const entry of pkg.files ?? []) {
  check(existsSync(path.join(root, entry)), `package.json files entry does not exist: ${entry}`)
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const packed = spawnSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  cwd: root,
  encoding: 'utf8',
  shell: process.platform === 'win32',
  timeout: 60_000,
})
if (packed.status !== 0) {
  failures.push(`npm pack --dry-run failed (exit ${packed.status}): ${(packed.stderr || packed.stdout || '').slice(0, 1200)}`)
} else {
  try {
    const text = packed.stdout
    const start = text.indexOf('[')
    const end = text.lastIndexOf(']')
    const info = JSON.parse(text.slice(start, end + 1))[0]
    const paths = new Set((info.files ?? []).map(file => file.path))
    for (const relative of required) {
      if (relative === 'AGENTS.md' || relative === 'CLAUDE.md') continue
      check(paths.has(relative), `npm pack output is missing required file: ${relative}`)
    }
    check([...paths].includes('index.js'), 'npm pack output lacks index.js')
    check(![...paths].some(file => /(^|\/)(?:node_modules|\.tmp|\.git|tests)\//.test(file) || file.endsWith('.tgz')), 'npm pack output contains development-only files')
    check(info.size <= 2 * 1024 * 1024, 'packed tarball is unexpectedly large')
    console.log(`[pack:check] npm would pack ${paths.size} files (${info.size} bytes)`)
  } catch (error) {
    failures.push(`could not parse npm pack --dry-run JSON: ${error.message}`)
  }
}

if (failures.length > 0) {
  console.error('[pack:check] FAILED')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log('[pack:check] ok: manifest, locales, icon, patch, docs, and packed file list are consistent')
