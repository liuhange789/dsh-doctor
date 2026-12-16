import path from 'node:path'
import { readText, walk } from '../kit/fsx.js'
import { addIssue, createReport } from '../kit/report.js'
import { satisfies } from '../kit/semver.js'
import { checkBundleContract, installedVersions, isDshBundle } from '../kit/profile.js'
import { dshPackages } from './detect.js'

const REGISTER_HINT = /tools\.register|registerTool\s*\(|registerCommand\s*\(|commands\.register/
const TOOL_NAME = /name\s*:\s*['"`]([a-z][a-z0-9_]*[a-z0-9])['"`]/g
const ENV_KEY = /process\.env\.([A-Z][A-Z0-9_]{2,})|process\.env\[['"]([A-Z][A-Z0-9_]{2,})['"]\]/g
const SLOT_HINT = /slotId?\s*:\s*['"`]([a-z0-9-]+)['"`]/g
const ROUTE = /(?:route|path)\s*:\s*['"`](\/[a-zA-Z0-9\-_/:]+)['"`]/g

const REMOVED_APIS = [
  { needle: 'Session.events', since: '0.2.0', note: 'Session.events was replaced by the event log surface' },
  { needle: 'ctx.agent.loop', since: '0.2.0', note: 'agent.loop is no longer exposed on the context' },
  { needle: 'ApiProxy', since: '0.1.7', note: 'ApiProxy was removed from dsh-llm' },
  { needle: 'ctx.session.query', since: '0.2.0', note: 'sessionQuery moved to the session surface' },
  { needle: 'agent.inbox.push', since: '0.2.1', note: 'agent/inbox/spliced replaced inbox.push' },
]

const QUOTES = new Set(["'", '"', '`'])
const CALL_FOLLOWERS = new Set(['.', '(', ')', '?', '!', '['])

/**
 * A removed API named in a message, a symbol table or a comment is quoted, not
 * called. Flagging a plugin because it prints an API name is how a diagnostic
 * tool loses trust, so only a real call site counts: not quoted on the left,
 * followed by an accessor or a call on the right.
 */
export function isCallSite(text, index, needle) {
  if (QUOTES.has(text[index - 1])) return false
  return CALL_FOLLOWERS.has(text[index + needle.length])
}

/** First offset where `needle` is actually called, or -1. */
export function firstCallSite(text, needle) {
  let from = 0
  for (;;) {
    const index = text.indexOf(needle, from)
    if (index === -1) return -1
    if (isCallSite(text, index, needle)) return index
    from = index + needle.length
  }
}

/** JS files of one installed plugin, bounded. */
async function pluginSources(plugin, deep) {
  const libDir = path.join(plugin.dir, 'lib')
  const entries = await walk(libDir, { deep, maxDepth: 4, maxEntries: 400 })
  const files = entries.filter((entry) => !entry.dir && entry.name.endsWith('.js') && !entry.oversized)
  const sources = []
  for (const file of files) {
    const text = await readText(file.path)
    if (text) sources.push({ file: file.path, text })
  }
  return sources
}

/** Names a plugin registers as tools or commands, with file evidence. */
function collectNames(sources) {
  const names = new Map()
  for (const source of sources) {
    const index = source.text.search(REGISTER_HINT)
    if (index === -1) continue
    const window = source.text.slice(index, index + 4000)
    TOOL_NAME.lastIndex = 0
    let match
    while ((match = TOOL_NAME.exec(window))) {
      const name = match[1]
      if (!names.has(name)) names.set(name, { name, file: source.file, line: lineOf(source.text, windowIndex(source.text, index, match.index)) })
    }
  }
  return [...names.values()]
}

function windowIndex(text, base, offset) {
  return base + offset
}

function lineOf(text, index) {
  let line = 1
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1
  return line
}

function collectEnvKeys(sources) {
  const keys = new Map()
  for (const source of sources) {
    ENV_KEY.lastIndex = 0
    let match
    while ((match = ENV_KEY.exec(source.text))) {
      const key = match[1] ?? match[2]
      if (!keys.has(key)) keys.set(key, { key, file: source.file, line: lineOf(source.text, match.index) })
    }
  }
  return [...keys.values()]
}

function collectSlots(sources) {
  const slots = new Map()
  for (const source of sources) {
    SLOT_HINT.lastIndex = 0
    let match
    while ((match = SLOT_HINT.exec(source.text))) {
      const key = match[1]
      if (!slots.has(key)) slots.set(key, { key, file: source.file, line: lineOf(source.text, match.index) })
    }
  }
  return [...slots.values()]
}

/**
 * Run every doctor check. Pure with respect to the collected context: it never
 * writes, never spawns, and every issue carries file/field evidence.
 */
export async function runChecks(context, options = {}) {
  const report = createReport('dsh-doctor', {
    profile: context.profileName,
    dshVersion: context.dsh.version,
    dshSource: context.dsh.source,
    pluginCount: context.plugins.length,
  })
  const ignore = new Set((options.ignore ?? []).map((name) => String(name)))
  const dshVersion = context.dsh.version
  const profile = context.profile
  const seen = new Set()
  const push = (issue) => {
    if (ignore.has(issue.package) || seen.has(issue.code + issue.id)) return
    seen.add(issue.code + issue.id)
    addIssue(report, issue)
  }

  if (!profile.exists) {
    push({
      id: 'D000-profile',
      code: 'D000',
      severity: 'critical',
      title: `Profile "${context.profileName}" does not exist`,
      detail: `No profile directory at ${profile.dir}. dsh falls back to a shipped template until one is created.`,
      evidence: [profile.dir],
      fix: { kind: 'config', command: `dsh plugin --profile ${context.profileName} add <plugin>` },
    })
    return report
  }

  // D001 — the same package installed at more than one version.
  for (const packageName of Object.keys(profile.dependencies ?? {})) {
    const versions = await installedVersions(packageName, context.profileName, context.env)
    if (versions.length > 1) {
      push({
        id: `D001-${packageName}`,
        package: packageName,
        code: 'D001',
        severity: 'high',
        title: `${packageName} is installed at ${versions.length} versions`,
        detail: 'Two copies load twice, register duplicate tools, and the second one silently wins. This is the classic "my plugin stopped working after an upgrade".',
        evidence: versions.map((version) => `${packageName}@${version}`),
        affected: [packageName],
        fix: {
          kind: 'pin',
          command: `dsh plugin --profile ${context.profileName} add ${packageName}@${versions[0]}`,
          detail: `pin to ${versions[0]}`,
        },
      })
    }
  }

  // Scan sources once, then reuse for D002/D009/D010/D012.
  const perPlugin = new Map()
  for (const plugin of context.plugins) {
    const sources = await pluginSources(plugin, context.deep)
    perPlugin.set(plugin.packageName, sources)
  }

  // D002 — one tool name claimed by two plugins.
  const toolOwners = new Map()
  for (const [packageName, sources] of perPlugin) {
    for (const entry of collectNames(sources)) {
      const owners = toolOwners.get(entry.name) ?? []
      owners.push({ packageName, ...entry })
      toolOwners.set(entry.name, owners)
    }
  }
  for (const [toolName, owners] of toolOwners) {
    if (owners.length < 2) continue
    push({
      id: `D002-${toolName}`,
      package: owners[1].packageName,
      code: 'D002',
      severity: 'high',
      title: `Tool name "${toolName}" is registered by ${owners.length} plugins`,
      detail: 'The model can only see one of them; the other plugin looks installed but its tool never runs. Keep one and remove the other.',
      evidence: owners.map((owner) => `${owner.packageName} → ${path.basename(owner.file)}:${owner.line}`),
      affected: owners.map((owner) => owner.packageName),
      fix: {
        kind: 'remove',
        command: `dsh plugin --profile ${context.profileName} remove ${owners[owners.length - 1].packageName}`,
        detail: `remove ${owners[owners.length - 1].packageName}`,
      },
    })
  }

  // D004/D005/D006 — manifest contract per installed bundle.
  for (const plugin of context.plugins) {
    const contract = checkBundleContract(plugin.manifest, { dshVersion })
    for (const finding of contract.findings) {
      if (finding.ok) continue
      const code = finding.code === 'P004' ? 'D004' : 'D005'
      const severity = finding.code === 'P004' || finding.code === 'P002' ? 'critical' : 'high'
      const fix =
        finding.code === 'P004'
          ? { kind: 'upgrade', command: `dsh plugin --profile ${context.profileName} add ${plugin.packageName}@latest`, detail: `update ${plugin.packageName} to a release that supports dsh ${dshVersion ?? ''}`.trim() }
          : { kind: 'remove', command: `dsh plugin --profile ${context.profileName} remove ${plugin.packageName}`, detail: 'this build can never mount without the bundle patch' }
      push({
        id: `${code}-${plugin.packageName}-${finding.code}`,
        package: plugin.packageName,
        code,
        severity,
        title:
          finding.code === 'P004'
            ? `${plugin.packageName}@${plugin.manifest.version} does not support dsh ${dshVersion}`
            : `${plugin.packageName}@${plugin.manifest.version} cannot mount: ${finding.detail}`,
        detail: `${finding.field}: ${finding.detail}`,
        evidence: [`${plugin.packageName}: ${finding.field}`, path.join(plugin.dir, 'package.json')],
        affected: [plugin.packageName],
        fix,
      })
    }

    // D006 — peer dependency drift against what the profile actually has.
    const peers = plugin.manifest.peerDependencies ?? {}
    const installed = await dshPackages(profile.dir, context.deep)
    for (const [peer, range] of Object.entries(peers)) {
      if (!peer.startsWith('@deepseek-ai/')) continue
      const actual = installed.get(peer)
      if (!actual) continue
      if (satisfies(actual, range)) continue
      push({
        id: `D006-${plugin.packageName}-${peer}`,
        package: plugin.packageName,
        code: 'D006',
        severity: 'high',
        title: `${plugin.packageName} expects ${peer} ${range}, profile has ${actual}`,
        detail: 'Peer ranges that miss the installed copy usually show up as a missing service at load time, not as an install error.',
        evidence: [`${plugin.packageName}: peerDependencies.${peer} = ${range}`, `${peer}@${actual} installed`],
        affected: [plugin.packageName],
        fix: { kind: 'upgrade', command: `dsh plugin --profile ${context.profileName} add ${plugin.packageName}@latest`, detail: 'update the plugin to a build aligned with this dsh minor' },
      })
    }

    // D008 — declared as a local link while also installed from the registry.
    const declared = profile.dependencies?.[plugin.packageName]
    if (typeof declared === 'string' && /^(file:|link:|workspace:)/.test(declared)) {
      const versions = await installedVersions(plugin.packageName, context.profileName, context.env)
      if (versions.length > 1) {
        push({
          id: `D008-${plugin.packageName}`,
          package: plugin.packageName,
          code: 'D008',
          severity: 'medium',
          title: `${plugin.packageName} is both linked and installed`,
          detail: `The profile declares ${declared}, and the registry copy ${versions[0]} is still on disk. Two load paths, one plugin id.`,
          evidence: [`dependencies.${plugin.packageName} = ${declared}`, ...versions.map((version) => `${plugin.packageName}@${version} on disk`)],
          affected: [plugin.packageName],
          fix: { kind: 'pin', command: `dsh plugin --profile ${context.profileName} add ${plugin.packageName}@${versions[0]}`, detail: `pin to ${versions[0]} and drop the link` },
        })
      }
    }
  }

  // D009 — two plugins reading the same environment key.
  const envOwners = new Map()
  for (const [packageName, sources] of perPlugin) {
    for (const entry of collectEnvKeys(sources)) {
      const owners = envOwners.get(entry.key) ?? []
      owners.push({ packageName, ...entry })
      envOwners.set(entry.key, owners)
    }
  }
  for (const [key, owners] of envOwners) {
    const distinct = new Set(owners.map((owner) => owner.packageName))
    if (distinct.size < 2) continue
    push({
      id: `D009-${key}`,
      package: [...distinct][1],
      code: 'D009',
      severity: 'medium',
      title: `Env key ${key} is read by ${distinct.size} plugins`,
      detail: 'Two plugins sharing one key silently share one value; changing it for one breaks the other.',
      evidence: owners.map((owner) => `${owner.packageName} → ${path.basename(owner.file)}:${owner.line}`),
      affected: [...distinct],
      fix: { kind: 'config', detail: 'give each plugin its own key, or one shared config entry that both read' },
    })
  }

  // D010 — calls into APIs this dsh removed. Only executable code counts: a
  // needle inside a string, a message or a comment is quoted, not called.
  for (const [packageName, sources] of perPlugin) {
    for (const source of sources) {
      for (const api of REMOVED_APIS) {
        const index = firstCallSite(source.text, api.needle)
        if (index === -1) continue
        push({
          id: `D010-${packageName}-${api.needle}`,
          package: packageName,
          code: 'D010',
          severity: dshVersion && satisfies(dshVersion, `>=${api.since}`) ? 'critical' : 'medium',
          title: `${packageName} calls ${api.needle}, removed in dsh ${api.since}`,
          detail: api.note,
          evidence: [`${packageName} → ${path.basename(source.file)}:${lineOf(source.text, index)}`, `current dsh ${dshVersion ?? 'unknown'}`],
          affected: [packageName],
          fix: { kind: 'upgrade', command: `dsh plugin --profile ${context.profileName} add ${packageName}@latest`, detail: 'update to a build that uses the current API' },
        })
      }
    }
  }

  // D012 — the same slot id claimed twice on the client side.
  const slotOwners = new Map()
  for (const [packageName, sources] of perPlugin) {
    for (const entry of collectSlots(sources)) {
      const owners = slotOwners.get(entry.key) ?? []
      owners.push({ packageName, ...entry })
      slotOwners.set(entry.key, owners)
    }
  }
  for (const [slot, owners] of slotOwners) {
    const distinct = new Set(owners.map((owner) => owner.packageName))
    if (distinct.size < 2) continue
    push({
      id: `D012-${slot}`,
      package: [...distinct][1],
      code: 'D012',
      severity: 'low',
      title: `Slot "${slot}" is claimed by ${distinct.size} plugins`,
      detail: 'Client contributions in the same slot id overwrite each other; only the last one painted stays visible.',
      evidence: owners.map((owner) => `${owner.packageName} → ${path.basename(owner.file)}:${owner.line}`),
      affected: [...distinct],
      fix: { kind: 'config', detail: 'give each client contribution its own slot id' },
    })
  }

  // D003 — two plugins claiming the same HTTP route.
  const routeOwners = new Map()
  for (const [packageName, sources] of perPlugin) {
    for (const source of sources) {
      ROUTE.lastIndex = 0
      let match
      while ((match = ROUTE.exec(source.text))) {
        const route = match[1]
        const owners = routeOwners.get(route) ?? []
        owners.push({ packageName, file: source.file, line: lineOf(source.text, match.index) })
        routeOwners.set(route, owners)
      }
    }
  }
  for (const [route, owners] of routeOwners) {
    const distinct = new Set(owners.map((owner) => owner.packageName))
    if (distinct.size < 2) continue
    push({
      id: `D003-${route}`,
      package: [...distinct][1],
      code: 'D003',
      severity: 'medium',
      title: `Route ${route} is declared by ${distinct.size} plugins`,
      detail: 'Whichever mounts last owns the path; the other plugin page returns 404 or the wrong handler.',
      evidence: owners.map((owner) => `${owner.packageName} → ${path.basename(owner.file)}:${owner.line} (${route})`),
      affected: [...distinct],
      fix: { kind: 'config', detail: `rename the route in one plugin, or disable one of ${[...distinct].join(', ')}` },
    })
  }

  // D007 — generation directories nobody links to.
  const generationsDir = path.join(profile.dir, '.generations')
  const liveText = await readText(path.join(generationsDir, 'live'))
  const liveTarget = liveText ? path.basename(liveText.trim()) : null
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
  for (const entry of await walk(generationsDir, { maxDepth: 1, maxEntries: 500 })) {
    if (!entry.dir) continue
    if (entry.depth !== 0) continue
    if (liveTarget && entry.name === liveTarget) continue
    if ((entry.mtime ?? 0) > sevenDaysAgo) continue
    push({
      id: `D007-${entry.name}`,
      code: 'D007',
      severity: 'low',
      title: `Orphaned generation ${entry.name}`,
      detail: 'Nothing links to this generation any more. It keeps its bytes on disk until it is removed.',
      evidence: [path.join(generationsDir, entry.name), liveTarget ? `live generation: ${liveTarget}` : 'no live generation recorded'],
      fix: { kind: 'remove', command: `clean_scan then clean_apply for this path`, detail: 'dsh-clean reclaims generations with a recycle bin' },
    })
  }

  // D011 — recent load failures in install and runtime logs.
  const logs = await recentLogs(profile.dir, context.home)
  for (const log of logs) {
    for (const plugin of context.plugins) {
      const lineIndex = log.text.indexOf(plugin.packageName)
      if (lineIndex === -1) continue
      const errorIndex = log.text.search(/Cannot find module|ERR_|Error:|failed to load|SyntaxError|TypeError/)
      if (errorIndex === -1) continue
      const snippet = log.text.slice(errorIndex, errorIndex + 240).split('\n')[0]
      push({
        id: `D011-${plugin.packageName}-${path.basename(log.file)}`,
        package: plugin.packageName,
        code: 'D011',
        severity: 'high',
        title: `Recent log mentions ${plugin.packageName} next to a load error`,
        detail: 'A plugin that throws while loading keeps the rest of the profile running, so the only trace is this log line.',
        evidence: [`${log.file}`, snippet],
        affected: [plugin.packageName],
        fix: { kind: 'remove', command: `dsh plugin --profile ${context.profileName} remove ${plugin.packageName}`, detail: 'remove it, confirm the profile boots, then reinstall' },
      })
    }
  }

  return report
}

/** Tail of the newest install/runtime logs, bounded to 256 KB each. */
async function recentLogs(profileDir, home) {
  const out = []
  const candidates = [path.join(profileDir, '.plugin-manager', 'logs'), path.join(home, 'logs')]
  for (const root of candidates) {
    for (const entry of await walk(root, { maxDepth: 3, maxEntries: 200, includeExtensions: ['.log'] })) {
      if (entry.dir) continue
      if ((entry.mtime ?? 0) < Date.now() - 14 * 24 * 60 * 60 * 1000) continue
      const text = await readText(entry.path, 256 * 1024)
      if (text) out.push({ file: entry.path, text })
    }
  }
  return out
}
