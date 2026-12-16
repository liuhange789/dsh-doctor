import { readFile } from 'node:fs/promises'
import { zstdDecompressSync } from 'node:zlib'
import path from 'node:path'
import { readDir, statSafe } from './fsx.js'
import { sessionsRoot } from './paths.js'

const ZSTD_MAGIC = 4247762216

/**
 * Locate every complete Zstandard frame in a concatenated-frame session log.
 * Mirrors the frame walk used by the DSH JSONL persistence backend so partial
 * tails (a running session) are skipped instead of throwing.
 */
export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return frames
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) return frames
    offset += 4
    if (offset === buffer.length) return frames
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 24) !== 0) return frames
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return frames
    offset += remainingHeaderBytes
    let torn = false
    for (;;) {
      if (buffer.length - offset < 3) {
        torn = true
        break
      }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      if (blockType === 3) return frames
      const payloadBytes = blockType === 1 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) {
        torn = true
        break
      }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (torn) return frames
    if (checksum) {
      if (buffer.length - offset < 4) return frames
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return frames
}

/** Decode a concatenated-frame Zstandard buffer to UTF-8 text. */
export function decodeZstdFrames(buffer) {
  const parts = []
  for (const frame of scanZstdFrames(buffer)) {
    try {
      parts.push(zstdDecompressSync(buffer.subarray(frame.start, frame.end)))
    } catch {
      // A corrupt frame ends the readable log; earlier frames stay usable.
      break
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** Parse a session log file into events (plain JSONL or .jsonl.zstd). */
export async function readSessionEvents(file) {
  const buffer = await readFile(file)
  const text = file.endsWith('.zstd') ? decodeZstdFrames(buffer) : buffer.toString('utf8')
  const events = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      events.push(JSON.parse(trimmed))
    } catch {
      // Skip an unparsable line rather than failing the whole session.
    }
  }
  return events
}

/** Find every session log under $DSH_HOME/sessions, newest first. */
export async function listSessions(env = process.env, options = {}) {
  const root = sessionsRoot(env)
  const { limit = 200 } = options
  const out = []
  for (const workspace of await readDir(root)) {
    if (!workspace.isDirectory()) continue
    const workspaceDir = path.join(root, workspace.name)
    for (const session of await readDir(workspaceDir)) {
      if (!session.isDirectory()) continue
      const sessionDir = path.join(workspaceDir, session.name)
      for (const file of await readDir(sessionDir)) {
        if (!file.isFile()) continue
        if (!/^session.*\.jsonl(\.zstd)?$/.test(file.name)) continue
        const full = path.join(sessionDir, file.name)
        const info = await statSafe(full)
        if (!info) continue
        out.push({
          id: session.name,
          workspace: decodeWorkspaceName(workspace.name),
          file: full,
          bytes: info.size,
          mtime: info.mtimeMs,
        })
      }
    }
  }
  out.sort((a, b) => b.mtime - a.mtime)
  return out.slice(0, limit)
}

/** Resolve a session id or prefix to one session record. */
export async function resolveSession(idOrPrefix, env = process.env) {
  const sessions = await listSessions(env, { limit: 500 })
  if (!idOrPrefix) return sessions[0] ?? null
  const needle = String(idOrPrefix).trim().toLowerCase()
  return (
    sessions.find((session) => session.id.toLowerCase() === needle) ??
    sessions.find((session) => session.id.toLowerCase() === `session-${needle}`) ??
    sessions.find((session) => session.id.toLowerCase().includes(needle)) ??
    null
  )
}

/** Session folders are encoded workspace names; keep the raw folder label. */
function decodeWorkspaceName(name) {
  return name.replace(/^--/, '').replace(/--$/, '')
}
