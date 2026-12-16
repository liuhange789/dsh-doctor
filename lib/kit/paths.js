import os from 'node:os'
import path from 'node:path'

/** Resolve the DSH home directory: $DSH_HOME, else ~/.dsh. */
export function dshHome(env = process.env) {
  const fromEnv = env.DSH_HOME && env.DSH_HOME.trim()
  return path.resolve(fromEnv || path.join(os.homedir(), '.dsh'))
}

/** Profile directory for a profile name. */
export function profileDir(name = 'web', env = process.env) {
  return path.join(dshHome(env), 'profiles', String(name || 'web'))
}

/** Sessions root. */
export function sessionsRoot(env = process.env) {
  return path.join(dshHome(env), 'sessions')
}

/** Storage root (caches, projections). */
export function storagesRoot(env = process.env) {
  return path.join(dshHome(env), 'storages')
}

/** Candidate log roots, most specific first. */
export function logRoots(env = process.env) {
  const home = dshHome(env)
  return [path.join(home, 'logs'), path.join(home, 'log'), path.join(home, 'plugin-manager', 'logs')]
}

/** Directory this plugin may write into, under DSH home. */
export function pluginDataDir(plugin, env = process.env) {
  return path.join(dshHome(env), 'plugin-data', plugin)
}

/** True when `child` resolves inside `root` (symlink-escape safe for existing paths). */
export function isInside(root, child) {
  const rel = path.relative(path.resolve(root), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
