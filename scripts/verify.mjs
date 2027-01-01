// Static repository checks (no network, no dependencies).

import { execFileSync } from 'node:child_process'
import { access, readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_NAME, ROOT, isSemver, readPackage } from './shared.mjs'

const REQUIRED_SOURCE_FILES = [
  'index.js',
  'client.js',
  'cordis.patch.yml',
  'locale/zh.json',
  'locale/en.json',
  'icon.svg',
  'README.md',
  'CHANGELOG.md',
  'scripts/shared.mjs',
  'scripts/version.mjs',
  'scripts/check-dsh.mjs',
  'scripts/verify.mjs',
  'scripts/pack.mjs',
  'scripts/check-artifact.mjs',
  'tests/version.test.mjs',
  'tests/plugin.test.mjs',
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml',
  '.github/workflows/update-dsh.yml',
]

const REQUIRED_SCRIPTS = [
  'test',
  'verify',
  'pack',
  'check:artifact',
  'check:dsh',
  'version:detect',
  'version:update-dsh',
  'version:notes',
]

async function exists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

function fail(message, failures) {
  failures.push(message)
}

async function expandFiles(rootDir, pattern) {
  if (!pattern.includes('*')) return (await exists(resolve(rootDir, pattern))) ? [pattern] : []
  const dir = resolve(rootDir, pattern.slice(0, pattern.lastIndexOf('/')))
  const re = new RegExp(`^${pattern.slice(pattern.lastIndexOf('/') + 1).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile() && re.test(entry.name))
    .map((entry) => `${pattern.slice(0, pattern.lastIndexOf('/') + 1)}${entry.name}`)
}

async function main() {
  const failures = []
  const manifest = await readPackage(ROOT)

  // 1. Manifest identity and SemVer.
  if (manifest.name !== PLUGIN_NAME) fail(`package.json name must be ${PLUGIN_NAME}`, failures)
  if (!isSemver(manifest.version)) fail(`package.json version is not SemVer: ${manifest.version}`, failures)
  if (!isSemver(manifest.dshVersion)) fail(`package.json dshVersion is not SemVer: ${manifest.dshVersion}`, failures)
  if (manifest.engines?.dsh !== `^${manifest.dshVersion}`) {
    fail(`engines.dsh must be "^${manifest.dshVersion}", got ${JSON.stringify(manifest.engines?.dsh)}`, failures)
  }
  if (typeof manifest.engines?.node !== 'string' || manifest.engines.node.length === 0) {
    fail('package.json engines.node is missing', failures)
  }
  for (const script of REQUIRED_SCRIPTS) {
    if (typeof manifest.scripts?.[script] !== 'string' || manifest.scripts[script].length === 0) {
      fail(`package.json script "${script}" is missing`, failures)
    }
  }

  // 2. Plugin manifest surfaces still used by client.js / index.js.
  if (manifest.dsh?.manifestVersion !== 1) fail('dsh.manifestVersion must stay 1', failures)
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must point at ./cordis.patch.yml', failures)
  if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web', failures)
  if (manifest.dsh?.client?.immediately !== true) fail('dsh.client.immediately must stay true', failures)
  for (const dep of ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-slots']) {
    if (!manifest.dsh?.client?.inject?.includes(dep)) fail(`dsh.client.inject must include ${dep}`, failures)
  }

  // 3. Required files and export/file whitelists.
  for (const relative of REQUIRED_SOURCE_FILES) {
    if (!(await exists(resolve(ROOT, relative)))) fail(`required file is missing: ${relative}`, failures)
  }
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    for (const file of await expandFiles(ROOT, target)) {
      if (!(await exists(resolve(ROOT, file)))) fail(`export ${key} points at a missing file: ${file}`, failures)
    }
  }
  for (const target of Object.values(manifest.exports ?? {})) {
    if ((await expandFiles(ROOT, target)).length === 0) fail(`export target matches no files: ${target}`, failures)
  }
  const shipped = new Set()
  for (const pattern of manifest.files ?? []) {
    if (/^(?:scripts|tests|\.github)(?:\/|$)/.test(pattern)) {
      fail(`package.json files must not ship ${pattern}`, failures)
    }
    const matched = await expandFiles(ROOT, pattern)
    if (matched.length === 0) fail(`package.json files entry matches nothing: ${pattern}`, failures)
    for (const file of matched) shipped.add(file)
  }
  for (const required of [
    'index.js',
    'client.js',
    'cordis.patch.yml',
    'locale/zh.json',
    'locale/en.json',
    'icon.svg',
    'README.md',
    'CHANGELOG.md',
  ]) {
    if (!shipped.has(required)) fail(`package.json files must ship ${required}`, failures)
  }

  // 4. Config and locale files.
  const patch = await readFile(resolve(ROOT, 'cordis.patch.yml'), 'utf8')
  if (!/id:\s*halo-mcp-connect\b/.test(patch)) fail('cordis.patch.yml must insert halo-mcp-connect', failures)
  if (!/name:\s*['"]@deepseek-ai\/dsh-mcp-client['"]/.test(patch)) {
    fail('cordis.patch.yml must mount @deepseek-ai/dsh-mcp-client', failures)
  }
  if (!/failOnStartupError:\s*false/.test(patch)) fail('cordis.patch.yml must set failOnStartupError: false', failures)
  for (const locale of ['zh', 'en']) {
    const parsed = JSON.parse(await readFile(resolve(ROOT, `locale/${locale}.json`), 'utf8'))
    if (typeof parsed?.meta?.title !== 'string' || typeof parsed?.meta?.description !== 'string') {
      fail(`locale/${locale}.json must define meta.title and meta.description`, failures)
    }
  }

  // 5. Source markers for the routes and the 0.3.0-rc.5 compatibility paths.
  const host = await readFile(resolve(ROOT, 'index.js'), 'utf8')
  for (const [name, pattern] of [
    ['exact fetch route registration', /connection\.fetch\.register\(/],
    ['GET and POST route methods', /methods:\s*\[['"]GET['"],\s*['"]POST['"]\]/],
    ['tools.getAll() counting', /registry\.getAll\(\)/],
    ['legacy tools.schemas() fallback', /registry\.schemas\(\)/],
    ['inactive/expired entry message match', /no longer \(\?:active\|available\)/],
    ['runtime package.json version read', /new URL\(['"]\.\/package\.json['"],\s*import\.meta\.url\)/],
    ['preflight clientInfo version', /clientInfo:\s*\{\s*name:\s*'halo-mcp-connect',\s*version:\s*VERSION\s*\}/],
  ]) {
    if (!pattern.test(host)) fail(`index.js is missing: ${name}`, failures)
  }
  if (/method:\s*['"]PUT['"]/.test(host)) fail('index.js must not advertise or use PUT', failures)
  const client = await readFile(resolve(ROOT, 'client.js'), 'utf8')
  for (const [name, pattern] of [
    ['POST write method', /method:\s*'POST'/],
    ['bundle module loader registration', /__ModuleLoader__\.load\(/],
    ['plugins.bundle.config slot', /slots\.inject\(['"]plugins\.bundle\.config['"]/],
    ['locale dictionary registration', /locale\.register\(/],
  ]) {
    if (!pattern.test(client)) fail(`client.js is missing: ${name}`, failures)
  }
  if (/method:\s*['"]PUT['"]/.test(client)) fail('client.js must not write with PUT', failures)

  // 6. The runtime version must equal the manifest version.
  const hostModule = await import(pathToFileURL(resolve(ROOT, 'index.js')).href)
  if (hostModule.VERSION !== manifest.version) {
    fail(`index.js VERSION is ${hostModule.VERSION}, expected package.json version ${manifest.version}`, failures)
  }

  // 7. JS syntax.
  const jsFiles = ['index.js', 'client.js']
  for (const dir of ['scripts', 'tests']) {
    try {
      for (const entry of await readdir(resolve(ROOT, dir))) {
        if (/\.(?:mjs|js)$/.test(entry)) jsFiles.push(`${dir}/${entry}`)
      }
    } catch {
      // Optional directory.
    }
  }
  for (const file of jsFiles) {
    try {
      execFileSync(process.execPath, ['--check', resolve(ROOT, file)], { stdio: 'pipe' })
    } catch (error) {
      fail(`syntax check failed for ${file}: ${error.stderr?.toString().trim() ?? error.message}`, failures)
    }
  }

  // 8. Documentation keeps the same version, tarball name and compatibility target.
  const version = manifest.version
  const dshVersion = manifest.dshVersion
  const tarball = `${PLUGIN_NAME}-${version}.tgz`
  const download = `https://github.com/ban-sky/${PLUGIN_NAME}/releases/download/v${version}/${tarball}`
  const readme = await readFile(resolve(ROOT, 'README.md'), 'utf8')
  const changelog = await readFile(resolve(ROOT, 'CHANGELOG.md'), 'utf8')
  if (!readme.includes(tarball)) fail(`README.md does not reference ${tarball}`, failures)
  if (!readme.includes(download)) fail(`README.md does not reference ${download}`, failures)
  if (!readme.includes(dshVersion)) fail(`README.md does not mention DSH ${dshVersion}`, failures)
  if (!readme.includes('GET/POST')) fail('README.md must document GET/POST', failures)
  if (!changelog.includes(`## ${version}`)) fail(`CHANGELOG.md has no "## ${version}" entry`, failures)
  if (!changelog.includes(dshVersion)) fail(`CHANGELOG.md does not mention DSH ${dshVersion}`, failures)

  if (failures.length > 0) {
    for (const message of failures) console.error(`FAIL ${message}`)
    throw new Error(`${failures.length} verification check(s) failed`)
  }
  console.log(`verify: ok (version ${version}, DSH ${dshVersion}, ${jsFiles.length} JS files)`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
