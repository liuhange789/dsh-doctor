import { blockingCount, counts, sortedIssues } from '../kit/report.js'
import { bullets, code, severityBadge, table, truncate } from '../kit/md.js'

/** Fixed-format headline plus one row per issue. */
export function renderScan(report, t, options = {}) {
  const tally = counts(report)
  const blocking = blockingCount(report)
  const lines = [t('headline', { total: tally.total, blocking })]
  const context = [
    `${t('profile')}: ${report.meta.profile}`,
    `dsh: ${report.meta.dshVersion ?? t('unknown')}`,
    `${t('plugins')}: ${report.meta.pluginCount}`,
  ].join(' · ')
  lines.push(context)
  if (!report.issues.length) {
    lines.push('', t('clean'))
    return lines.join('\n')
  }
  lines.push('')
  lines.push(
    table(
      [t('col.id'), t('col.severity'), t('col.issue')],
      sortedIssues(report).map((issue) => [issue.id, severityBadge(issue.severity), truncate(issue.title, 90)]),
    ),
  )
  lines.push('')
  lines.push(t('explainNext'))
  if (options.deep === false) lines.push(t('deepHint'))
  return lines.join('\n')
}

/** One issue in full, with evidence and the fix. */
export function renderIssue(issue, t, context = {}) {
  const lines = [`${severityBadge(issue.severity)} ${issue.code} — ${issue.title}`]
  if (issue.detail) lines.push('', issue.detail)
  lines.push('', `${t('why')}:`)
  lines.push(bullets(issue.evidence.map((item) => code(truncate(item, 160)))))
  if (issue.affected?.length) lines.push('', `${t('affected')}: ${issue.affected.join(', ')}`)
  if (issue.fix) {
    lines.push('', `${t('fix')} (${issue.fix.kind})`)
    if (issue.fix.detail) lines.push(issue.fix.detail)
    if (issue.fix.command) lines.push(code(issue.fix.command))
  }
  if (issue.downgraded) lines.push('', t('downgraded'))
  if (context.profileName) lines.push('', t('applyNext', { profile: context.profileName }))
  return lines.join('\n')
}

/** Fix plan, dry-run by default. */
export function renderPlan(result, t) {
  const lines = [result.applied ? t('planApplied', { count: result.edits, backupId: result.backupId }) : t('planDryRun', { count: result.edits })]
  if (result.plan.length) {
    lines.push('')
    lines.push(
      table(
        [t('col.id'), t('col.action'), t('col.field'), t('col.before'), t('col.after')],
        result.plan.map((item) => [
          item.issueId,
          item.action,
          item.field ?? '—',
          item.before === null || item.before === undefined ? '—' : truncate(item.before, 24),
          item.after === null || item.after === undefined ? '—' : truncate(item.after, 24),
        ]),
      ),
    )
  }
  const manual = result.plan.filter((item) => !item.ok)
  if (manual.length) {
    lines.push('', t('manual'))
    for (const item of manual) lines.push(`- ${item.issueId}: ${item.reason ?? item.command ?? ''}`)
  }
  if (result.applied) lines.push('', t('undo', { backupId: result.backupId }))
  else if (result.edits) lines.push('', t('commitHint'))
  return lines.join('\n')
}
