/** Markdown helpers shared by every report renderer. */

export function truncate(text, limit = 200) {
  const value = String(text ?? '')
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 1))}…`
}

export function code(text) {
  return '`' + String(text ?? '').replace(/`/g, '\u02cb') + '`'
}

export function fenced(text, lang = '') {
  return ['```' + lang, String(text ?? '').replace(/```/g, '`\u200b`\u200b`'), '```'].join('\n')
}

export function table(headers, rows) {
  const head = `| ${headers.join(' | ')} |`
  const divider = `| ${headers.map(() => '---').join(' | ')} |`
  const body = rows.map((row) => `| ${row.map((cell) => String(cell ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`)
  return [head, divider, ...body].join('\n')
}

export function bullets(items, marker = '-') {
  return items.filter(Boolean).map((item) => `${marker} ${item}`).join('\n')
}

export function section(title, body) {
  if (!body) return `## ${title}`
  return `## ${title}\n\n${body}`
}

export function severityBadge(severity) {
  switch (severity) {
    case 'critical':
      return '[CRITICAL]'
    case 'high':
      return '[HIGH]'
    case 'medium':
      return '[MEDIUM]'
    case 'low':
      return '[LOW]'
    default:
      return '[INFO]'
  }
}

/** Absolute paths are collapsed to <home>/… or <workspace>/… before rendering. */
export function relativize(text, roots) {
  let out = String(text ?? '')
  for (const [label, root] of roots) {
    if (!root) continue
    const normalized = String(root).replace(/\\/g, '\\\\')
    out = out.replace(new RegExp(normalized.replace(/\\\\/g, '\\\\'), 'gi'), label)
    out = out.split(String(root)).join(label)
  }
  return out
}
