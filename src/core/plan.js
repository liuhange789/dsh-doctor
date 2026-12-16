import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { findIssue } from '../kit/report.js'

/** Version of a package spec inside a profile dependency map. */
function declaredVersion(spec) {
  const value = String(spec ?? '').trim()
  const match = /^(?:[\^~]|>=?|<=?)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(value)
  return match ? match[1] : null
}

/**
 * Turn issues into concrete edits. `remove` and `pin` change the profile
 * dependency map; `config` and `upgrade` only produce a command.
 */
export function buildPlan(report, context, issueIds) {
  const ids = issueIds?.length ? issueIds : report.issues.map((issue) => issue.id)
  const plan = []
  for (const id of ids) {
    const issue = findIssue(report, id)
    if (!issue) {
      plan.push({ issueId: id, ok: false, reason: 'issue not in the latest scan' })
      continue
    }
    const fix = issue.fix ?? { kind: 'config' }
    const packageName = issue.affected?.[0] ?? null
    if (fix.kind === 'remove' && packageName) {
      const before = context.profile.dependencies?.[packageName] ?? null
      plan.push({
        issueId: id,
        ok: Boolean(before),
        action: 'remove',
        file: path.join(context.profile.dir, 'package.json'),
        field: `dependencies.${packageName}`,
        before,
        after: null,
        command: fix.command ?? `dsh plugin --profile ${context.profileName} remove ${packageName}`,
        reason: before ? null : `${packageName} is not declared in this profile`,
      })
      continue
    }
    if ((fix.kind === 'pin' || fix.kind === 'upgrade') && packageName) {
      const before = context.profile.dependencies?.[packageName] ?? null
      const pinned = fix.kind === 'pin' ? declaredVersion(before) ?? extractVersion(fix.command) : extractVersion(fix.command)
      const after = pinned ? (fix.kind === 'pin' ? pinned : `^${pinned}`) : null
      plan.push({
        issueId: id,
        ok: Boolean(after),
        action: fix.kind,
        file: path.join(context.profile.dir, 'package.json'),
        field: `dependencies.${packageName}`,
        before,
        after,
        command: fix.command ?? null,
        reason: after ? null : 'no target version could be derived; upgrade the plugin manually',
      })
      continue
    }
    plan.push({
      issueId: id,
      ok: false,
      action: 'config',
      file: null,
      field: null,
      before: null,
      after: null,
      command: fix.command ?? null,
      reason: fix.detail ?? 'this issue needs a manual config change; no file is edited',
    })
  }
  return plan
}

function extractVersion(command) {
  const match = /@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$/.exec(String(command ?? ''))
  return match ? match[1] : null
}

/**
 * Apply a plan. Dry-run unless `mode === 'apply'`. Only the profile manifest is
 * rewritten, and only after a byte-copy backup that can be restored.
 */
export async function applyPlan(plan, context, options = {}) {
  const { mode = 'dry-run', dataDir } = options
  const edits = plan.filter((item) => item.ok && item.file && item.field)
  if (mode !== 'apply') {
    return { plan, applied: false, edits: edits.length, backupId: null }
  }
  if (!edits.length) return { plan, applied: false, edits: 0, backupId: null }
  const manifestPath = path.join(context.profile.dir, 'package.json')
  const original = await readFile(manifestPath, 'utf8')
  const manifest = JSON.parse(original)
  manifest.dependencies = manifest.dependencies ?? {}
  for (const edit of edits) {
    const packageName = edit.field.replace(/^dependencies\./, '')
    if (edit.action === 'remove') delete manifest.dependencies[packageName]
    else if (edit.after) manifest.dependencies[packageName] = edit.after
  }
  const backupId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const backupDir = path.join(dataDir, 'backups', backupId)
  await mkdir(backupDir, { recursive: true })
  await writeFile(path.join(backupDir, 'package.json'), original, 'utf8')
  await writeFile(path.join(backupDir, 'manifest.json'), `${JSON.stringify({ profile: context.profileName, edits }, null, 2)}\n`, 'utf8')
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return { plan, applied: true, edits: edits.length, backupId }
}

/** Restore one backup produced by applyPlan. */
export async function restoreBackup(dataDir, backupId, context) {
  const backup = path.join(dataDir, 'backups', String(backupId), 'package.json')
  const original = await readFile(backup, 'utf8')
  await writeFile(path.join(context.profile.dir, 'package.json'), original, 'utf8')
  return { backupId, restored: true, file: path.join(context.profile.dir, 'package.json') }
}
