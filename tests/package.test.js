import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

test('manifest is a zero-dependency DSH bundle with compatible engines and exports', () => {
  assert.equal(pkg.name, 'deeperseek-harness')
  assert.equal(pkg.version, '0.3.0')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, './index.js')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(pkg.engines?.dsh, '^0.3.0-rc.4')
  assert.equal(pkg.dependencies, undefined)
  assert.equal(pkg.peerDependencies?.['@deepseek-ai/dsh-fs-exec-host'], '0.3.0-rc.4')
  assert.equal(pkg.peerDependencies?.['@deepseek-ai/dsh-sandbox'], '0.3.0-rc.4')
  assert.equal(pkg.peerDependenciesMeta?.['@deepseek-ai/dsh-fs-exec-host']?.optional, true)
  assert.equal(pkg.peerDependenciesMeta?.['@deepseek-ai/dsh-sandbox']?.optional, true)
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.ok(Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-connection'))
  assert.ok(Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
  assert.ok(pkg.files.includes('client.js'))
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(pkg.files.includes('src'))
  assert.ok(pkg.files.includes('locale'))
  assert.ok(pkg.files.includes('docs'))
  assert.ok(pkg.files.includes('icon.svg'))
  assert.ok(pkg.files.includes('cordis.patch.yml'))
})

test('host entry derives inject from core and registered feature services', async () => {
  const entry = await import('../index.js')
  const { features } = await import('../src/features/index.js')
  assert.equal(entry.name, 'deeperseek-harness')
  assert.equal(typeof entry.apply, 'function')
  assert.deepEqual(entry.inject, ['tools', 'agents', 'fs', 'workingDirectory'])
  assert.deepEqual(features.map(feature => feature.id), ['hashline', 'timeline-compact'])
  assert.equal(new Set(entry.inject).size, entry.inject.length)
  assert.equal(entry.inject.length, 2 + new Set(features.flatMap(feature => feature.services ?? [])).size)
  for (const feature of features) {
    assert.equal(typeof feature.id, 'string')
    assert.ok(feature.defaultConfig !== undefined)
    assert.ok(Array.isArray(feature.settings?.fields))
  }
})

test('bundle patch inserts the deeperseek-harness row with the hashline feature configured', () => {
  const patch = readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /-\s+insert:/)
  assert.match(patch, /id:\s*deeperseek-harness\b/)
  assert.match(patch, /name:\s*['"]?deeperseek-harness['"]?/)
  assert.match(patch, /hashline:\s*\n\s+enabled:\s*true/)
})

test('display metadata exists in English and Chinese and the icon is a valid, small, self-contained SVG', () => {
  for (const locale of ['en', 'zh']) {
    const json = JSON.parse(readFileSync(path.join(root, `locale/${locale}.json`), 'utf8'))
    assert.ok(json.meta.title.length >= 4, locale)
    assert.ok(json.meta.description.length >= 60, locale)
    assert.ok(!json.meta.detail, 'no detail document is claimed; README is the fallback')
  }
  assert.match(JSON.parse(readFileSync(path.join(root, 'locale/en.json'), 'utf8')).meta.title, /Deeperseek Harness/)
  assert.match(JSON.parse(readFileSync(path.join(root, 'locale/zh.json'), 'utf8')).meta.title, /Deeperseek Harness/)
  const icon = readFileSync(path.join(root, 'icon.svg'), 'utf8')
  assert.ok(statSync(path.join(root, 'icon.svg')).size <= 256 * 1024)
  assert.ok(icon.trim().startsWith('<svg'))
  assert.ok(icon.includes('viewBox="0 0 36 36"'))
  assert.ok(!/<script\b|<foreignObject\b|<style\b|\son[a-z]+\s*=|<image\b/i.test(icon))
  assert.ok(icon.includes('deeperseekHarnessHash'))
})

test('documentation, context files, license, and example feature template ship with the bundle', () => {
  for (const file of ['README.md', 'README.en.md', 'CLAUDE.md', 'AGENTS.md', 'LICENSE', 'docs/EXTENDING.md', 'docs/VERIFICATION.md', 'examples/feature-template.js']) {
    assert.ok(statSync(path.join(root, file)).isFile(), file)
  }
  assert.equal(
    readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'),
    readFileSync(path.join(root, 'AGENTS.md'), 'utf8'),
    'AGENTS.md must stay byte-identical to CLAUDE.md',
  )
  const template = readFileSync(path.join(root, 'examples/feature-template.js'), 'utf8')
  assert.match(template, /installAgent\(api\)/)
  assert.match(template, /agentCtx\.effect/)
})

test('pack:check validates manifest and actual npm pack file list', () => {
  const result = spawnSync(process.execPath, ['scripts/check-package.js'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 90_000,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /\[pack:check\] ok:/)
})
