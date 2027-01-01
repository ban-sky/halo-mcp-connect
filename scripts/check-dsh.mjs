// Pre-flight compatibility check for a target DSH release.
//
// This is the guard for the automatic adapter workflow: before the plugin
// adopts a newer DSH version, download the published packages that make up
// that release from npm and verify that the surfaces halo-mcp-connect relies
// on still exist in their published source. A breaking upstream change makes
// the check fail with a concrete list, so the workflow opens an issue instead
// of tagging a broken "adapted" release.

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DSH_PACKAGE,
  ROOT,
  emitOutputs,
  fetchWithTimeout,
  getPackageVersionMetadata,
  isSemver,
  log,
  readPackage,
} from './shared.mjs'

/**
 * Surfaces the plugin depends on, checked against the published `src/` of
 * each @deepseek-ai package. Patterns target stable API facts (class names,
 * method names, field names, protocol literals) rather than implementation
 * details, so ordinary refactors pass and real contract breaks fail.
 */
export const CONTRACTS = [
  {
    pkg: '@deepseek-ai/dsh-config-editor',
    checks: [
      ['ConfigEditor class', /export class ConfigEditor extends Service\b/],
      ['entries() lists profile rows', /entries\(\)\s*:\s*Entry\[\]/],
      ['edit(entry, change) contract', /async edit\(\s*entry:\s*Entry,\s*change:/],
      ['expired entry error wording', /Configuration entry is no longer available/],
      ['inactive entry error wording', /Configuration plugin is no longer active/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-plugin-manager',
    checks: [
      ['PluginManager class', /class PluginManager\b/],
      ['listPlugins() inventory', /async listPlugins\(\)\s*:\s*Promise<PluginInfo\[\]>/],
      ['setPluginEnabled(entryId, enabled)', /setPluginEnabled\(id:\s*PluginEntryId,\s*enabled:\s*boolean\)/],
      ['PluginInfo.patchId', /patchId:\s*string/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-host-plugin-inventory',
    checks: [
      ['PluginEntryId type', /export type PluginEntryId = Branded<'PluginEntryId'>/],
      ['PluginInventoryEntry.entryId', /readonly entryId:\s*PluginEntryId/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-tools',
    checks: [
      ['ToolsService class', /export class ToolsService extends Service\b/],
      ['tools.getAll() registry listing', /getAll\(scope\?:\s*ScopeKey\)\s*:\s*readonly ToolDefinition\[\]/],
      ['ToolDefinition extends ToolSchema', /interface ToolDefinition extends ToolSchema\b/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-connection',
    checks: [
      ['HostConnectionService class', /export class HostConnectionService extends Service\b/],
      ['HostConnectionHandle.fetch', /readonly fetch:\s*HostConnectionFetch/],
      ['fetch route register()', /register\(route:\s*ConnectionFetchRoute\):\s*\(\)\s*=>\s*Promise<void>/],
      ['route methods exclude PUT', /ConnectionFetchMethod\s*=\s*'GET'\s*\|\s*'HEAD'\s*\|\s*'POST'/],
      ['host route registration hook', /register:\s*route\s*=>\s*this\.registerFetchRoute/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-mcp-client',
    checks: [
      ['StreamableHttpConfig type', /export interface StreamableHttpConfig\b/],
      ['streamable-http transport literals', /transport:\s*'streamable-http'/],
      ['serverName config field', /\bserverName:\s*string/],
      ['url config field', /\burl:\s*string/],
      ['headers config field', /\bheaders:\s*Record<string,\s*string>/],
      ['toolCallTimeoutMs config field', /\btoolCallTimeoutMs:\s*number/],
      ['failOnStartupError config field', /\bfailOnStartupError:\s*boolean/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-locale',
    checks: [
      ['locale.register()', /register\(ns:\s*string,\s*locale:\s*string,\s*dict:\s*LocaleDict\)/],
      ['locale.bind()', /bind\(ns:\s*string\)/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-ui-slots',
    checks: [
      ['SlotCore class', /export class SlotCore\b/],
      ['slots.register()', /register\(options:\s*ErasedOptions,\s*component:\s*unknown\)/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-ui-renderer',
    checks: [
      ['SlotRegistry class', /export class SlotRegistry extends Service\b/],
      ["'slots' service name", /super\(ctx,\s*'slots'\)/],
      ['slots.inject()', /inject\(key:\s*keyof SlotMap & string,\s*callback:\s*\(\)\s*=>\s*SlotInjectionEffect\)/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-ui-plugin-manager',
    checks: [
      ['plugins.bundle.config keyed root slot', /'plugins\.bundle\.config':\s*\{\s*kind:\s*'keyed';\s*scope:\s*'root'/],
    ],
  },
  {
    pkg: '@deepseek-ai/dsh-client-modules',
    checks: [
      ['ClientModuleLoaderTarget', /export interface ClientModuleLoaderTarget\b/],
      ['__ModuleLoader__.load registration', /load\(registration:\s*ClientBundleRegistration\):\s*void/],
      ['page global __ModuleLoader__', /__ModuleLoader__\?:\s*ClientModuleLoaderTarget/],
    ],
  },
]

async function collectSource(dir) {
  let output = ''
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) output += await collectSource(full)
    else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) output += `\n${await readFile(full, 'utf8')}`
  }
  return output
}

async function fetchTarball(url, file) {
  const response = await fetchWithTimeout(url, { headers: { 'user-agent': 'halo-mcp-connect-maintenance' } }, 60000)
  if (!response.ok) throw new Error(`tarball download failed (HTTP ${response.status}): ${url}`)
  await writeFile(file, Buffer.from(await response.arrayBuffer()))
}

/**
 * Check every contract package for one DSH release.
 *
 * @param {string} target
 * @param {{registryRoot?: string, workDir?: string}} [options]
 * @returns {Promise<{target: string, packages: Array<{pkg: string, version: string, passed: number, failed: string[]}>}>}
 */
export async function checkDshVersion(target, options = {}) {
  if (!isSemver(target)) throw new Error(`target DSH version is not SemVer: ${JSON.stringify(target)}`)
  const workDir = options.workDir ?? (await mkdtemp(join(tmpdir(), 'halo-mcp-connect-check-')))
  const cleanup = options.workDir === undefined
  const packages = []
  try {
    const meta = await getPackageVersionMetadata(DSH_PACKAGE, target)
    const releaseDeps = { ...(meta.dependencies ?? {}), ...(meta.peerDependencies ?? {}) }
    for (const contract of CONTRACTS) {
      const version = releaseDeps[contract.pkg] ?? target
      const metadata = await getPackageVersionMetadata(contract.pkg, version)
      const tarball = metadata?.dist?.tarball
      if (typeof tarball !== 'string') {
        throw new Error(`${contract.pkg}@${version} has no dist.tarball in registry metadata`)
      }
      const slug = contract.pkg.replace(/^@/, '').replace(/[\\/]/g, '-')
      const dir = join(workDir, slug)
      const tgz = join(workDir, `${slug}.tgz`)
      await fetchTarball(tarball, tgz)
      await mkdir(dir, { recursive: true })
      execFileSync('tar', ['-xzf', tgz, '-C', dir], { stdio: 'pipe' })
      const source = await collectSource(join(dir, 'package', 'src'))
      const failed = []
      let passed = 0
      for (const [name, pattern] of contract.checks) {
        if (pattern.test(source)) passed += 1
        else failed.push(name)
      }
      packages.push({ pkg: contract.pkg, version, passed, failed })
    }
    return { target, packages }
  } finally {
    if (cleanup) await rm(workDir, { recursive: true, force: true })
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const index = argv.indexOf('--version')
  const rootDir = ROOT
  let target = index === -1 ? undefined : argv[index + 1]
  if (target === undefined) {
    const manifest = await readPackage(rootDir)
    target = manifest.dshVersion
  }
  target = String(target).replace(/^v/, '')
  const result = await checkDshVersion(target)
  let failed = 0
  for (const row of result.packages) {
    if (row.failed.length === 0) {
      log(`ok   ${row.pkg}@${row.version} (${row.passed} contract points)`)
    } else {
      failed += row.failed.length
      log(`FAIL ${row.pkg}@${row.version}`)
      for (const name of row.failed) log(`     - missing: ${name}`)
    }
  }
  await emitOutputs({ target, checked: result.packages.length, failed })
  if (failed > 0) {
    throw new Error(`DSH ${target} no longer satisfies ${failed} plugin contract point(s); see the list above`)
  }
  log(`Checked @deepseek-ai/dsh@${target}: all ${result.packages.length} packages satisfy the plugin contract.`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
