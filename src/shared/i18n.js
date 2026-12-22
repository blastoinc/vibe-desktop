const catalogs = { en: require('./locales/en.json'), es: require('./locales/es.json') }
const locales = { en: 'en-US', es: 'es-ES' }

function negotiate(preference, languages = []) {
  for (const tag of [preference, ...languages]) {
    try {
      const { language } = new Intl.Locale(tag)
      if (Object.hasOwn(locales, language)) return language
    } catch { /* Skip invalid system tags. */ }
  }
  return 'en'
}

function translator(language) {
  const messages = catalogs[language]
  return (key, values = {}) => messages[key].replace(/{{(\w+)}}/g, (_, name) => String(values[name]))
}

function dateTime(language, value) {
  return new Intl.DateTimeFormat(locales[language], { dateStyle: 'medium', timeStyle: 'short' }).format(value)
}
module.exports = { catalogs, locales, negotiate, translator, dateTime }
