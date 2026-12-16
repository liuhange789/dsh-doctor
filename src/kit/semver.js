/** Minimal semver: parse, compare and range satisfaction (no dependencies). */

const VERSION_RE = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/

/** Parse a version string into comparable parts, or null. */
export function parse(version) {
  const match = VERSION_RE.exec(String(version ?? ''))
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
    raw: String(version).trim(),
  }
}

function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a)
  const bNum = /^\d+$/.test(b)
  if (aNum && bNum) return Number(a) - Number(b)
  if (aNum) return -1
  if (bNum) return 1
  return a < b ? -1 : a > b ? 1 : 0
}

/** Compare parsed versions (prerelease aware). */
export function compare(a, b) {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  const ap = a.prerelease
  const bp = b.prerelease
  if (ap.length === 0 && bp.length === 0) return 0
  if (ap.length === 0) return 1
  if (bp.length === 0) return -1
  for (let i = 0; i < Math.max(ap.length, bp.length); i += 1) {
    if (ap[i] === undefined) return -1
    if (bp[i] === undefined) return 1
    const diff = compareIdentifiers(ap[i], bp[i])
    if (diff !== 0) return diff
  }
  return 0
}

/** True when version string is valid semver. */
export function valid(version) {
  return parse(version) !== null
}

function bump(version, part) {
  if (part === 'major') return { major: version.major + 1, minor: 0, patch: 0, prerelease: [] }
  if (part === 'minor') return { major: version.major, minor: version.minor + 1, patch: 0, prerelease: [] }
  return { major: version.major, minor: version.minor, patch: version.patch + 1, prerelease: [] }
}

function upperBoundOfCaret(version) {
  if (version.major > 0) return bump(version, 'major')
  if (version.minor > 0) return bump(version, 'minor')
  return bump(version, 'patch')
}

function upperBoundOfTilde(version) {
  if (version.minor !== undefined) {
    return { major: version.major, minor: version.minor + 1, patch: 0, prerelease: [] }
  }
  return bump(version, 'major')
}

function parseComparator(token) {
  const mo = /^(\^|~|>=|>|<=|<|=)?\s*(.+)$/.exec(token)
  if (!mo) return null
  const op = mo[1] ?? '='
  const rest = mo[2]
  if (rest === '*' || rest === 'x' || rest === 'X') return { op: 'any' }
  const parts = parse(rest)
  if (parts) return { op, version: parts }
  const loose = /^v?(\d+)(?:\.(\d+|x|X))?(?:\.(\d+|x|X))?$/.exec(rest)
  if (!loose) return null
  const major = Number(loose[1])
  const minorRaw = loose[2]
  const patchRaw = loose[3]
  const minor = minorRaw === undefined || /^[xX]$/.test(minorRaw) ? undefined : Number(minorRaw)
  const patch = patchRaw === undefined || /^[xX]$/.test(patchRaw) ? undefined : Number(patchRaw)
  if (minor === undefined) return { op: op === '=' ? 'any' : op, version: { major, minor: 0, patch: 0, prerelease: [] }, partial: 'major' }
  if (patch === undefined) return { op, version: { major, minor, patch: 0, prerelease: [] }, partial: 'minor' }
  return { op, version: { major, minor, patch, prerelease: [] } }
}

function satisfiesComparator(version, comparator) {
  if (comparator.op === 'any') return true
  const target = comparator.version
  const cmp = compare(version, target)
  if (comparator.partial === 'minor') {
    return version.major === target.major && version.minor === target.minor
  }
  switch (comparator.op) {
    case '=':
      return cmp === 0
    case '>':
      return cmp > 0
    case '>=':
      return cmp >= 0
    case '<':
      return cmp < 0
    case '<=':
      return cmp <= 0
    case '^': {
      if (cmp < 0) return false
      return compare(version, upperBoundOfCaret(target)) < 0
    }
    case '~': {
      if (cmp < 0) return false
      return compare(version, upperBoundOfTilde(target)) < 0
    }
    default:
      return false
  }
}

/**
 * Does `version` satisfy `range`? Supports `||`, space-separated comparators,
 * `^`, `~`, `x` wildcards and hyphen ranges. Invalid input returns false.
 */
export function satisfies(version, range) {
  const parsedVersion = parse(version)
  if (!parsedVersion) return false
  const text = String(range ?? '').trim()
  if (!text || text === '*' || text === 'latest') return true
  for (const alternative of text.split('||')) {
    const clause = alternative.trim()
    if (!clause) continue
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(clause)
    if (hyphen) {
      const low = parse(hyphen[1])
      const high = parse(hyphen[2])
      if (!low || !high) continue
      if (compare(parsedVersion, low) >= 0 && compare(parsedVersion, high) <= 0) return true
      continue
    }
    const tokens = clause.split(/\s+/).filter(Boolean)
    const comparators = tokens.map(parseComparator)
    if (comparators.some((comparator) => comparator === null)) continue
    if (comparators.every((comparator) => satisfiesComparator(parsedVersion, comparator))) return true
  }
  return false
}

/** Sort helper: newest first, invalid versions last. */
export function sortDesc(versions) {
  return [...versions].sort((a, b) => {
    const pa = parse(a)
    const pb = parse(b)
    if (!pa && !pb) return 0
    if (!pa) return 1
    if (!pb) return -1
    return compare(pb, pa)
  })
}
