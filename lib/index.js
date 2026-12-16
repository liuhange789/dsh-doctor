import path from 'node:path'
import { createI18n } from './kit/i18n.js'
import { pluginDataDir } from './kit/paths.js'
import { findIssue } from './kit/report.js'
import { createLogger, registerCommand, registerTool } from './kit/host.js'
import { collectContext } from './core/detect.js'
import { runChecks } from './core/checks.js'
import { applyPlan, buildPlan, restoreBackup } from './core/plan.js'
import { renderIssue, renderPlan, renderScan } from './core/render.js'
import { en, zh } from './i18n.js'

export const name = 'dsh-doctor'
export const inject = ['tools', 'commands']

const DEFAULT_CONFIG = {
  profile: 'web',
  deep: false,
  ignore: [],
  locale: 'auto',
  dataDir: '',
}

export function apply(ctx, config = {}) {
  const settings = { ...DEFAULT_CONFIG, ...config }
  const t = createI18n({ en, zh }, { locale: settings.locale }).t
  const log = createLogger(ctx, name)
  const dataDir = settings.dataDir || pluginDataDir(name)
  const disposers = []
  let lastReport = null

  const scan = async (options = {}) => {
    const context = await collectContext({
      profile: options.profile ?? settings.profile,
      deep: options.deep ?? settings.deep,
      env: process.env,
    })
    const report = await runChecks(context, { ignore: settings.ignore })
    lastReport = { report, context }
    log.info(`scan ${context.profileName}: ${report.issues.length} issues`)
    return lastReport
  }

  const explain = async (issueId) => {
    const current = lastReport ?? (await scan())
    const issue = findIssue(current.report, issueId)
    if (!issue) throw new Error(t('issueNotFound', { id: issueId }))
    return renderIssue(issue, t, { profileName: current.context.profileName })
  }

  const fix = async (issueIds, mode, restoreBackupId) => {
    const current = lastReport ?? (await scan())
    if (restoreBackupId) {
      const result = await restoreBackup(dataDir, restoreBackupId, current.context)
      return `Restored ${result.file} from backup ${result.backupId}.`
    }
    const plan = buildPlan(current.report, current.context, issueIds)
    const result = await applyPlan(plan, current.context, { mode, dataDir })
    return renderPlan(result, t)
  }

  disposers.push(
    registerCommand(ctx, {
      name: 'doc-scan',
      description: 'Read-only scan of the current DSH profile for plugin conflicts: duplicate tool names, engine mismatches, missing bundle patches, orphaned installs.',
      input: '[profile] [--deep]',
      handler: async (raw) => {
        const tokens = raw.split(/\s+/).filter(Boolean)
        const deep = tokens.includes('--deep')
        const profile = tokens.find((token) => !token.startsWith('--'))
        const { report, context } = await scan({ profile, deep })
        return renderScan(report, t, { deep: context.deep })
      },
    }),
  )

  disposers.push(
    registerCommand(ctx, {
      name: 'doc-fix',
      description: 'Plan fixes for scan issues; dry-run unless --commit is passed.',
      input: '<id,id> [--commit]',
      handler: async (raw) => {
        const tokens = raw.split(/\s+/).filter(Boolean)
        const commit = tokens.includes('--commit')
        const idsPart = tokens.find((token) => !token.startsWith('--'))
        return fix(idsPart ? idsPart.split(',') : [], commit ? 'apply' : 'dry-run')
      },
    }),
  )

  disposers.push(
    registerCommand(ctx, {
      name: 'doc-restore',
      description: 'Restore the profile manifest from a doctor backup id.',
      input: '<backupId>',
      handler: async (raw) => fix([], 'apply', raw),
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'doctor_scan',
      description:
        'Read-only scan of a DSH profile for the reason a plugin stopped working: duplicate tool names, package/route collisions, engines.dsh mismatches, missing dsh.bundle patches, peer drift, orphaned generations and recent load failures. Use when the user reports "plugin not working", conflicts or something broken after an upgrade. Do not use it to edit anything; it never writes.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          profile: { type: 'string', description: 'Profile name, default web' },
          deep: { type: 'boolean', description: 'Also read node_modules to catch double installs (slower)' },
        },
      },
      async execute(args) {
        const { report, context } = await scan({ profile: args.profile, deep: args.deep })
        return renderScan(report, t, { deep: context.deep })
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'doctor_explain_issue',
      description:
        'Explain one issue id from the latest doctor_scan with its file/line evidence, what it affects and the exact fix. Use after doctor_scan when the user asks why an issue is there.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          issueId: { type: 'string', description: 'Issue id printed by doctor_scan' },
        },
        required: ['issueId'],
      },
      async execute(args) {
        return explain(String(args.issueId ?? ''))
      },
    }),
  )

  disposers.push(
    registerTool(ctx, {
      name: 'doctor_plan_fix',
      description:
        'Build and optionally apply a fix plan for doctor issues. Only the profile package.json is edited (remove/pin), always after a backup, and only with mode="apply"; default is dry-run. Use when the user says "fix it" after seeing the scan.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          issueIds: { type: 'array', items: { type: 'string' }, description: 'Issue ids to fix; empty means all' },
          mode: { type: 'string', enum: ['dry-run', 'apply'], description: 'dry-run (default) or apply' },
          restoreBackupId: { type: 'string', description: 'Restore a previous backup instead of planning' },
        },
      },
      async execute(args) {
        return fix(args.issueIds ?? [], args.mode === 'apply' ? 'apply' : 'dry-run', args.restoreBackupId)
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // Disposal is best effort.
      }
    }
  }
}
