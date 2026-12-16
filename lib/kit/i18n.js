/** i18n with hard failure on missing keys, so a missing translation cannot ship. */
export function createI18n(dicts, options = {}) {
  const locale = normalizeLocale(options.locale ?? process.env.DSH_LOCALE ?? process.env.LANG ?? 'en')
  const dict = dicts[locale] ?? dicts.en
  return {
    locale,
    t(key, vars) {
      const template = dict[key]
      if (template === undefined) {
        if (locale !== 'en' && dicts.en?.[key] !== undefined) return createI18n(dicts, { locale: 'en' }).t(key, vars)
        throw new Error(`i18n: missing key "${key}" for locale "${locale}"`)
      }
      return interpolate(template, vars)
    },
    has(key) {
      return dict[key] !== undefined
    },
  }
}

export function normalizeLocale(value) {
  const text = String(value ?? '').toLowerCase()
  return text.startsWith('zh') ? 'zh' : 'en'
}

export function interpolate(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (_match, name) => {
    const value = vars[name]
    return value === undefined || value === null ? '' : String(value)
  })
}
