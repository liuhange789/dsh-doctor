import { inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/**
 * Read a ZIP archive (docx/pptx/xlsx/odf) from a Buffer.
 * Returns a Map of entry name → Buffer for every stored/deflated file.
 * Corrupt archives return an empty map instead of throwing.
 */
export function readZip(buffer) {
  const entries = new Map()
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return entries
  const eocd = findEocd(buffer)
  if (!eocd) return entries
  const total = buffer.readUInt16LE(eocd + 10)
  const start = buffer.readUInt32LE(eocd + 16)
  let offset = start
  for (let i = 0; i < total; i += 1) {
    if (offset + 46 > buffer.length) break
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) break
    const compression = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (localOffset + 30 > buffer.length) continue
    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) continue
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    if (dataStart > buffer.length) continue
    const dataEnd = Math.min(buffer.length, dataStart + compressedSize)
    const raw = buffer.subarray(dataStart, dataEnd)
    let data
    if (compression === 0) data = Buffer.from(raw)
    else if (compression === 8) {
      try {
        data = inflateRawSync(raw)
      } catch {
        continue
      }
    } else continue
    if (uncompressedSize && data.length !== uncompressedSize) {
      // Keep the entry anyway: Office files occasionally write stale sizes.
    }
    entries.set(name, data)
  }
  return entries
}

function findEocd(buffer) {
  const floor = Math.max(0, buffer.length - 66560)
  for (let offset = buffer.length - 22; offset >= floor; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  return -1
}

/** Read one archive entry as UTF-8 text. */
export function zipText(entries, name) {
  const data = entries.get(name)
  return data ? data.toString('utf8') : null
}

/** Entry names that match a suffix or predicate. */
export function zipNames(entries, predicate) {
  const out = []
  for (const name of entries.keys()) {
    if (predicate(name)) out.push(name)
  }
  return out.sort()
}
