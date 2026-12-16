import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './paths.js'

export const MAX_FILE_BYTES = 8 * 1024 * 1024

/** Read JSON, returning `fallback` on any error. */
export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** Read UTF-8 text, returning null on error. */
export async function readText(file, limit = MAX_FILE_BYTES) {
  try {
    const info = await stat(file)
    if (info.size > limit) return null
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

/** Directory entries, empty on error. */
export async function readDir(dir) {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/** Stat without throwing. */
export async function statSafe(target) {
  try {
    return await stat(target)
  } catch {
    return null
  }
}

/** lstat without throwing. */
export async function lstatSafe(target) {
  try {
    return await lstat(target)
  } catch {
    return null
  }
}

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/** sha256 of a file, or null when unreadable. */
export async function fileSha256(file) {
  try {
    return await new Promise((resolve, reject) => {
      const hash = createHash('sha256')
      const stream = createReadStream(file)
      stream.on('data', (chunk) => hash.update(chunk))
      stream.on('error', reject)
      stream.on('end', () => resolve(hash.digest('hex')))
    })
  } catch {
    return null
  }
}

/**
 * Bounded, symlink-safe directory walk. Only paths inside `root` are visited;
 * `node_modules` is skipped unless `deep` is set; files above `maxFileBytes` are
 * listed but never read.
 */
export async function walk(root, options = {}) {
  const {
    deep = false,
    maxDepth = 4,
    maxEntries = 20000,
    maxFileBytes = MAX_FILE_BYTES,
    includeExtensions = null,
  } = options
  const out = []
  let realRoot
  try {
    realRoot = await realpath(root)
  } catch {
    return out
  }
  let visited = 0
  const stack = [{ dir: realRoot, depth: 0 }]
  while (stack.length) {
    const { dir, depth } = stack.pop()
    if (depth > maxDepth) continue
    for (const entry of await readDir(dir)) {
      if (visited++ > maxEntries) return out
      if (entry.name === 'node_modules' && !deep) continue
      if (entry.name === '.bin') continue
      const full = path.join(dir, entry.name)
      if (!isInside(realRoot, full)) continue
      if (entry.isSymbolicLink()) {
        out.push({ path: full, name: entry.name, dir: false, symlink: true, size: 0, depth })
        continue
      }
      if (entry.isDirectory()) {
        out.push({ path: full, name: entry.name, dir: true, symlink: false, size: 0, depth })
        stack.push({ dir: full, depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      const info = await statSafe(full)
      if (!info) continue
      const ext = path.extname(entry.name).toLowerCase()
      if (includeExtensions && !includeExtensions.includes(ext)) continue
      out.push({
        path: full,
        name: entry.name,
        dir: false,
        symlink: false,
        size: info.size,
        mtime: info.mtimeMs,
        depth,
        oversized: info.size > maxFileBytes,
      })
    }
  }
  return out
}

/** Total bytes of a directory tree, best effort, no symlink following. */
export async function dirSize(root, options = {}) {
  const { maxDepth = 6, maxEntries = 60000 } = options
  let total = 0
  let count = 0
  let realRoot
  try {
    realRoot = await realpath(root)
  } catch {
    return { bytes: 0, files: 0 }
  }
  const stack = [{ dir: realRoot, depth: 0 }]
  while (stack.length) {
    const { dir, depth } = stack.pop()
    if (depth > maxDepth) continue
    for (const entry of await readDir(dir)) {
      if (count++ > maxEntries) return { bytes: total, files: count, truncated: true }
      const full = path.join(dir, entry.name)
      if (!isInside(realRoot, full)) continue
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        stack.push({ dir: full, depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      const info = await statSafe(full)
      if (info) total += info.size
    }
  }
  return { bytes: total, files: count }
}

/** Format bytes the way the READMEs promise (4.2 GB / 830 MB). */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = n / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}
