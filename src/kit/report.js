/** Shared issue model: severity, evidence discipline, deterministic ordering. */

export const SEVERITIES = ['critical', 'high', 'medium', 'low']

export const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 }

/**
 * Create a report shell.
 * @param {string} plugin - plugin name producing the report.
 * @param {object} meta - extra header fields (profile, target, versions...).
 */
export function createReport(plugin, meta = {}) {
  return { plugin, meta, issues: [], generatedAt: new Date().toISOString() }
}

/**
 * Add one issue. An issue without evidence is downgraded to `low`, because the
 * contract is "no evidence, no verdict".
 */
export function addIssue(report, issue) {
  const evidence = Array.isArray(issue.evidence) ? issue.evidence.filter(Boolean) : []
  const severity = SEVERITIES.includes(issue.severity) ? issue.severity : 'low'
  const finalSeverity = evidence.length ? severity : 'low'
  const record = {
    id: issue.id,
    code: issue.code,
    severity: finalSeverity,
    title: issue.title,
    detail: issue.detail ?? '',
    evidence,
    affected: issue.affected ?? [],
    fix: issue.fix ?? null,
    downgraded: Boolean(evidence.length === 0 && severity !== 'low'),
  }
  report.issues.push(record)
  return record
}

/** Issues sorted by severity, then code, then id: stable for tests and diffs. */
export function sortedIssues(report) {
  return [...report.issues].sort((a, b) => {
    const rank = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    if (rank !== 0) return rank
    if (a.code !== b.code) return String(a.code).localeCompare(String(b.code))
    return String(a.id).localeCompare(String(b.id))
  })
}

/** Count issues by severity. */
export function counts(report) {
  const result = { critical: 0, high: 0, medium: 0, low: 0, total: report.issues.length }
  for (const issue of report.issues) result[issue.severity] = (result[issue.severity] ?? 0) + 1
  return result
}

/** Issues that make a plugin fail: critical + high. */
export function blockingCount(report) {
  return report.issues.filter((issue) => issue.severity === 'critical' || issue.severity === 'high').length
}

/** Look up one issue by id. */
export function findIssue(report, id) {
  return report.issues.find((issue) => issue.id === id) ?? null
}
