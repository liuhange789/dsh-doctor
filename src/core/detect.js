import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { readText, statSafe } from '../kit/fsx.js'
import { dshHome } from '../kit/paths.js'
import { installedPlugins, readProfile } from '../kit/profile.js'

/**
 * Detect the running dsh version. Order: DSH_VERSION env, the CLI that started
 * this process, then a globally installed @deepseek-ai/dsh.
 */
export async function detectDshVersion(env = process.env) {
  if (env.DSH_VERSION) return { version: String(env.DSH_VERSION).trim(), source: 'DSH_VERSION' }
  const fromArgv = await walkUpForPackage(process.argv[1], '@deepseek-ai/dsh')
  if (fromArgv) return { version: fromArgv.version, source: 'process' }
  const globalCandidates = [
    path.join(env.APPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    path.join(env.LOCALAPPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json',
    '/usr/lib/node_modules/@deepseek-ai/dsh/package.json',
  ]
  for (const candidate of globalCandidates) {
    if (!candidate) continue
    const text = await readText(candidate)
    if (!text) continue
    try {
      const manifest = JSON.parse(text)
      if (manifest.version) return { version: manifest.version, source: 'global' }
    } catch {
      // Keep looking.
    }
  }
  return { version: null, source: 'unknown' }
}

async function walkUpForPackage(entry, packageName) {
  let current = entry ? path.resolve(entry) : null
  for (let depth = 0; current && depth < 8; depth += 1) {
    const dir = (await statSafe(current))?.isDirectory() ? current : path.dirname(current)
    const text = await readText(path.join(dir, 'package.json'))
    if (text) {
      try {
        const manifest = JSON.parse(text)
        if (manifest.name === packageName && manifest.version) return manifest
      } catch {
        // Ignore malformed manifests on the way up.
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    current = parent
  }
  return null
}

/** Collect everything the checks need in one pass. */
export async function collectContext(options = {}) {
  const env = options.env ?? process.env
  const profileName = options.profile ?? 'web'
  const deep = options.deep === true
  const home = dshHome(env)
  const profile = await readProfile(profileName, env)
  const plugins = await installedPlugins(profileName, env)
  const dsh = await detectDshVersion(env)
  const dshPackageVersions = new Map()
  for (const plugin of plugins) {
    if (!plugin.packageName.startsWith('@deepseek-ai/')) continue
    dshPackageVersions.set(plugin.packageName, plugin.manifest.version)
  }
  return {
    env,
    home,
    deep,
    profileName,
    profile,
    plugins,
    dsh,
    dshPackageVersions,
    pluginByName: new Map(plugins.map((plugin) => [plugin.packageName, plugin])),
  }
}

/** All installed dsh package versions, including nested copies when deep. */
export async function dshPackages(profileDir, deep) {
  const modules = path.join(profileDir, 'node_modules', '@deepseek-ai')
  const out = new Map()
  for (const entry of await readdir(modules).catch(() => [])) {
    const manifest = await readText(path.join(modules, entry, 'package.json'))
    if (!manifest) continue
    try {
      out.set(`@deepseek-ai/${entry}`, JSON.parse(manifest).version)
    } catch {
      // Skip unparsable nested manifest.
    }
  }
  if (deep) {
    const pnpm = path.join(profileDir, 'node_modules', '.pnpm')
    for (const entry of await readdir(pnpm).catch(() => [])) {
      const at = entry.lastIndexOf('@')
      if (!entry.startsWith('@deepseek-ai+') || at <= 0) continue
      const packageName = `@deepseek-ai/${entry.slice('@deepseek-ai+'.length, at)}`
      const version = entry.slice(at + 1)
      if (!out.has(packageName)) out.set(packageName, version)
    }
  }
  return out
}
