import path from 'node:path'
import { dshHome, profileDir } from './paths.js'
import { readDir, readText, statSafe } from './fsx.js'
import { readFile } from 'node:fs/promises'
import { parse as parseSemver, satisfies, sortDesc } from './semver.js'

/**
 * Read a profile's declared state: dependency list, bundle order, install
 * manager metadata. Missing files return empty structures, never throw.
 */
export async function readProfile(name = 'web', env = process.env) {
  const dir = profileDir(name, env)
  const exists = Boolean(await statSafe(dir))
  const manifestText = await readText(path.join(dir, 'package.json'))
  let manifest = null
  try {
    manifest = manifestText ? JSON.parse(manifestText) : null
  } catch {
    manifest = null
  }
  const patchText = await readText(path.join(dir, 'cordis.patch.yml'))
  return {
    name,
    dir,
    exists,
    manifest,
    dependencies: manifest?.dependencies ?? {},
    bundles: manifest?.dsh?.profile?.bundles ?? [],
    userPatch: patchText ?? null,
    patchPath: path.join(dir, 'cordis.patch.yml'),
  }
}

/** Every profile directory under $DSH_HOME/profiles that looks like a profile. */
export async function listProfiles(env = process.env) {
  const root = path.join(dshHome(env), 'profiles')
  const out = []
  for (const entry of await readDir(root)) {
    if (!entry.isDirectory()) continue
    if (entry.name === 'node_modules') continue
    const manifestPath = path.join(root, entry.name, 'package.json')
    if (!(await statSafe(manifestPath))) continue
    out.push({ name: entry.name, dir: path.join(root, entry.name), manifestPath })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Read a plugin manifest from a directory, or null. */
export async function readPluginManifest(dir) {
  const text = await readText(path.join(dir, 'package.json'))
  if (!text) return null
  try {
    const manifest = JSON.parse(text)
    return { ...manifest, __dir: dir }
  } catch {
    return null
  }
}

/** Installed package directories directly under a profile's node_modules. */
export async function installedPlugins(name = 'web', env = process.env) {
  const modulesDir = path.join(profileDir(name, env), 'node_modules')
  const out = []
  for (const entry of await readDir(modulesDir)) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.')) continue
    if (entry.name.startsWith('@')) {
      for (const scoped of await readDir(path.join(modulesDir, entry.name))) {
        if (!scoped.isDirectory()) continue
        const dir = path.join(modulesDir, entry.name, scoped.name)
        const manifest = await readPluginManifest(dir)
        if (manifest) out.push({ packageName: `${entry.name}/${scoped.name}`, dir, manifest })
      }
      continue
    }
    const dir = path.join(modulesDir, entry.name)
    const manifest = await readPluginManifest(dir)
    if (manifest) out.push({ packageName: entry.name, dir, manifest })
  }
  return out.sort((a, b) => a.packageName.localeCompare(b.packageName))
}

/** Packages that declare a dsh.bundle patch (the ones that actually mount). */
export function isDshBundle(manifest) {
  return Boolean(manifest?.dsh?.bundle?.patch)
}

/**
 * Versions physically present for a package name inside a profile, covering
 * both the npm layout (nested node_modules) and the pnpm store layout.
 */
export async function installedVersions(packageName, name = 'web', env = process.env) {
  const profile = profileDir(name, env)
  const versions = new Set()
  const candidates = [
    path.join(profile, 'node_modules', ...packageName.split('/'), 'package.json'),
    path.join(profile, 'node_modules', '.pnpm', 'node_modules', ...packageName.split('/'), 'package.json'),
  ]
  for (const candidate of candidates) {
    const manifest = await readPluginManifest(path.dirname(candidate))
    if (manifest?.version) versions.add(manifest.version)
  }
  const pnpmDir = path.join(profile, 'node_modules', '.pnpm')
  const escaped = packageName.replace('/', '+')
  for (const entry of await readDir(pnpmDir)) {
    if (!entry.isDirectory()) continue
    if (!entry.name.startsWith(`${escaped}@`) && !entry.name.startsWith(`${packageName}@`)) continue
    const version = entry.name.slice(entry.name.lastIndexOf('@') + 1)
    if (version) versions.add(version)
  }
  return sortDesc([...versions])
}

/**
 * Validate one plugin manifest against the bundle contract.
 * Returns findings with the exact field that failed.
 */
export function checkBundleContract(manifest, options = {}) {
  const { dshVersion = null, filesOnDisk = null } = options
  const findings = []
  const name = manifest?.name ?? '(unnamed)'
  if (!manifest) {
    findings.push({ code: 'P001', field: 'package.json', ok: false, detail: 'missing or unparsable package.json', fix: 'add a valid package.json' })
    return { name, findings, ok: false }
  }
  const patch = manifest.dsh?.bundle?.patch
  if (!patch) {
    findings.push({ code: 'P002', field: 'dsh.bundle.patch', ok: false, detail: 'missing dsh.bundle.patch', fix: 'add "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }' })
  } else {
    findings.push({ code: 'P002', field: 'dsh.bundle.patch', ok: true, detail: patch })
  }
  const files = Array.isArray(manifest.files) ? manifest.files : null
  if (!files) {
    findings.push({ code: 'P003', field: 'files', ok: false, detail: 'missing files allow-list', fix: 'declare files so the patch and lib ship' })
  } else {
    const patchName = patch ? patch.replace(/^\.\//, '') : null
    const shipped = patchName ? files.some((item) => item === patchName || item === patch || item.startsWith(patchName.split('/')[0])) : false
    findings.push({ code: 'P003', field: 'files', ok: shipped, detail: shipped ? 'patch included in files' : `patch ${patchName ?? '?'} not covered by files`, fix: `add "${patchName ?? 'cordis.patch.yml'}" to files` })
  }
  const dshRange = manifest.engines?.dsh
  if (!dshRange) {
    findings.push({ code: 'P004', field: 'engines.dsh', ok: false, detail: 'missing engines.dsh', fix: 'declare engines.dsh with the range you actually tested' })
  } else if (dshVersion) {
    const ok = satisfies(dshVersion, dshRange)
    findings.push({ code: 'P004', field: 'engines.dsh', ok, detail: `${dshVersion} ${ok ? 'satisfies' : 'violates'} ${dshRange}`, fix: ok ? null : `widen or pin engines.dsh, current dsh is ${dshVersion}` })
  } else {
    findings.push({ code: 'P004', field: 'engines.dsh', ok: true, detail: dshRange })
  }
  if (!manifest.main) {
    findings.push({ code: 'P005', field: 'main', ok: false, detail: 'missing main entry', fix: 'set main to the compiled entry (lib/index.js)' })
  }
  if (filesOnDisk) {
    const mainMissing = manifest.main && !filesOnDisk.includes(manifest.main.replace(/^\.\//, ''))
    if (mainMissing) findings.push({ code: 'P006', field: 'main', ok: false, detail: `main ${manifest.main} is not on disk`, fix: 'build before packing' })
  }
  return { name, findings, ok: findings.every((finding) => finding.ok) }
}

/** Is `version` inside the declared dsh engines range? Null when undecidable. */
export function dshRangeAccepts(manifest, dshVersion) {
  const range = manifest?.engines?.dsh
  if (!range || !dshVersion || !parseSemver(dshVersion)) return null
  return satisfies(dshVersion, range)
}

/** Best-effort dsh version from a package on disk, else null. */
export async function detectDshVersion(env = process.env) {
  const candidates = [
    path.join(dshHome(env), 'profiles', 'web', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    path.join(dshHome(env), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
  ]
  for (const candidate of candidates) {
    const manifest = await readPluginManifest(path.dirname(candidate))
    if (manifest?.version) return manifest.version
  }
  return null
}

/** Raw bytes of a file, or null. */
export async function readBinary(file) {
  try {
    return await readFile(file)
  } catch {
    return null
  }
}
