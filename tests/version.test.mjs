import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compareSemver, isSemver, nextMinor, nextPatch } from '../scripts/shared.mjs'
import {
  bumpPatch,
  changelogSection,
  fetchLatestDshVersion,
  rewriteDshRefs,
  rewriteVersionRefs,
  updateDshTarget,
} from '../scripts/version.mjs'
import { checkDshVersion, CONTRACTS } from '../scripts/check-dsh.mjs'

test('SemVer helpers follow standard precedence and bumps', () => {
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0-rc.10') < 0, true)
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0-rc.5') === 0, true)
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0') < 0, true)
  assert.equal(compareSemver('0.3.0', '0.4.0-rc.1') < 0, true)
  assert.equal(compareSemver('0.4.0-rc.1', '0.3.0') > 0, true)
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2') === 0, true)
  assert.equal(isSemver('1.2.0'), true)
  assert.equal(isSemver('1.2'), false)
  assert.equal(nextMinor('1.3.0'), '1.4.0')
  assert.equal(nextPatch('1.3.0'), '1.3.1')
  assert.equal(nextPatch('0.3.0-rc.5'), '0.3.1')
})

test('version reference rewriting only touches plugin/dsh references', () => {
  const text = [
    'wget https://github.com/ban-sky/halo-mcp-connect/releases/download/v1.3.0/halo-mcp-connect-1.3.0.tgz',
    'sha256sum halo-mcp-connect-1.3.0.tgz',
    'see releases/tag/v1.3.0',
    'gh release download v1.3.0 --repo ban-sky/halo-mcp-connect',
    'install package halo-mcp-connect@1.3.0',
    'unrelated: dsh-session-delete-1.3.0.tgz (v1.3.0)',
  ].join('\n')
  const next = rewriteVersionRefs(text, '1.3.0', '1.4.0')
  assert.equal(
    next,
    [
      'wget https://github.com/ban-sky/halo-mcp-connect/releases/download/v1.4.0/halo-mcp-connect-1.4.0.tgz',
      'sha256sum halo-mcp-connect-1.4.0.tgz',
      'see releases/tag/v1.4.0',
      'gh release download v1.4.0 --repo ban-sky/halo-mcp-connect',
      'install package halo-mcp-connect@1.3.0',
      'unrelated: dsh-session-delete-1.3.0.tgz (v1.3.0)',
    ].join('\n'),
  )
  assert.equal(rewriteDshRefs('DSH 0.3.0-rc.5 兼容', '0.3.0-rc.5', '0.4.0-rc.1'), 'DSH 0.4.0-rc.1 兼容')
  assert.equal(rewriteDshRefs('no target here', '', '0.4.0-rc.1'), 'no target here')
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'hmc-version-'))
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'halo-mcp-connect',
        version: '1.3.0',
        dshVersion: '0.3.0-rc.5',
        engines: { node: '>=20', dsh: '^0.3.0-rc.5' },
      },
      null,
      2,
    ) + '\n',
  )
  await writeFile(
    join(root, 'README.md'),
    [
      'DSH 0.3.0-rc.5 support',
      'https://github.com/ban-sky/halo-mcp-connect/releases/download/v1.3.0/halo-mcp-connect-1.3.0.tgz',
      'gh release download v1.3.0 --repo ban-sky/halo-mcp-connect',
      '',
    ].join('\n'),
  )
  await writeFile(
    join(root, 'CHANGELOG.md'),
    '# Changelog\n\n## 1.3.0\n\n- Initial.\n\n## 1.2.0\n\n- Older.\n',
  )
  return root
}

test('updateDshTarget bumps the plugin minor version and refreshes docs', async () => {
  const root = await fixture()
  try {
    const result = await updateDshTarget({ rootDir: root, target: '0.4.0-rc.1', date: new Date(2026, 0, 2) })
    assert.equal(result.changed, true)
    assert.equal(result.previousVersion, '1.3.0')
    assert.equal(result.version, '1.4.0')
    assert.equal(result.dshVersion, '0.4.0-rc.1')
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert.equal(manifest.version, '1.4.0')
    assert.equal(manifest.dshVersion, '0.4.0-rc.1')
    assert.equal(manifest.engines.dsh, '^0.4.0-rc.1')
    assert.equal(manifest.engines.node, '>=20')
    const readme = await readFile(join(root, 'README.md'), 'utf8')
    assert.match(readme, /DSH 0\.4\.0-rc\.1 support/)
    assert.match(readme, /releases\/download\/v1\.4\.0\/halo-mcp-connect-1\.4\.0\.tgz/)
    assert.match(readme, /gh release download v1\.4\.0/)
    assert.doesNotMatch(readme, /0\.3\.0-rc\.5|v1\.3\.0|halo-mcp-connect-1\.3\.0/)
    const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
    assert.match(changelog, /## 1\.4\.0 — 2026-01-02/)
    assert.match(changelog, /Automatically adapted to DSH 0\.4\.0-rc\.1/)
    assert.equal(changelog.match(/## 1\.4\.0/g)?.length, 1)
    assert.ok(changelog.indexOf('## 1.4.0') < changelog.indexOf('## 1.3.0'))
    assert.ok(result.changedFiles.includes('package.json'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('updateDshTarget is idempotent and ignores older or equal targets', async () => {
  const root = await fixture()
  try {
    const same = await updateDshTarget({ rootDir: root, target: '0.3.0-rc.5' })
    assert.equal(same.changed, false)
    const older = await updateDshTarget({ rootDir: root, target: '0.3.0-rc.4' })
    assert.equal(older.changed, false)
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert.equal(manifest.version, '1.3.0')
    const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
    assert.equal((changelog.match(/## 1\.3\.0/g) ?? []).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bumpPatch bumps patch and records a Fixed entry', async () => {
  const root = await fixture()
  try {
    const result = await bumpPatch({ rootDir: root, note: 'Fix a typo.', date: new Date(2026, 1, 3) })
    assert.equal(result.version, '1.3.1')
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    assert.equal(manifest.version, '1.3.1')
    const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
    assert.match(changelog, /## 1\.3\.1 — 2026-02-03/)
    assert.match(changelog, /### Fixed\n\n- Fix a typo\./)
    const readme = await readFile(join(root, 'README.md'), 'utf8')
    assert.match(readme, /halo-mcp-connect-1\.3\.1\.tgz/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('changelogSection extracts the current release entry', () => {
  const text = '# Changelog\n\n## 1.4.0\n\n- New.\n\n## 1.3.0\n\n- Old.\n'
  assert.equal(changelogSection(text, '1.4.0'), '## 1.4.0\n\n- New.\n')
  assert.match(changelogSection(text, '1.3.0'), /## 1\.3\.0\n\n- Old\.\n$/)
  assert.throws(() => changelogSection(text, '9.9.9'), /no "## 9\.9\.9" entry/)
})

test('check-dsh contract table covers every package the plugin relies on', () => {
  const packages = CONTRACTS.map((contract) => contract.pkg)
  for (const expected of [
    '@deepseek-ai/dsh-config-editor',
    '@deepseek-ai/dsh-plugin-manager',
    '@deepseek-ai/dsh-host-plugin-inventory',
    '@deepseek-ai/dsh-tools',
    '@deepseek-ai/dsh-client-connection',
    '@deepseek-ai/dsh-mcp-client',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-ui-plugin-manager',
    '@deepseek-ai/dsh-client-modules',
  ]) {
    assert.ok(packages.includes(expected), `missing contract package ${expected}`)
  }
  const names = CONTRACTS.flatMap((contract) => contract.checks.map(([name]) => `${contract.pkg}:${name}`))
  for (const expected of [
    '@deepseek-ai/dsh-config-editor:entries() lists profile rows',
    '@deepseek-ai/dsh-config-editor:edit(entry, change) contract',
    '@deepseek-ai/dsh-config-editor:expired entry error wording',
    '@deepseek-ai/dsh-plugin-manager:listPlugins() inventory',
    '@deepseek-ai/dsh-plugin-manager:setPluginEnabled(entryId, enabled)',
    '@deepseek-ai/dsh-plugin-manager:PluginInfo.patchId',
    '@deepseek-ai/dsh-tools:tools.getAll() registry listing',
    '@deepseek-ai/dsh-client-connection:fetch route register()',
    '@deepseek-ai/dsh-client-locale:locale.register()',
    '@deepseek-ai/dsh-client-ui-renderer:slots.inject()',
    '@deepseek-ai/dsh-client-modules:__ModuleLoader__.load registration',
  ]) {
    assert.ok(names.includes(expected), `missing contract check ${expected}`)
  }
  assert.equal(typeof fetchLatestDshVersion, 'function')
  assert.equal(typeof checkDshVersion, 'function')
})
