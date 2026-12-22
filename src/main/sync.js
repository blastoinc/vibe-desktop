const { locales, negotiate } = require('../shared/i18n')
const { parse } = require('./security')

function systemLanguage(app, preference) {
  let preferred, fallback
  try { preferred = app.getPreferredSystemLanguages() } catch {}
  try { fallback = app.getLocale() } catch {}
  return negotiate(preference, [...(Array.isArray(preferred) ? preferred : []), fallback])
}

function acceptLanguage(language) {
  return locales[language] + ',' + language + ';q=0.9'
}

// Request policy only. Socket URLs are never navigation targets.
function workspaceRequest(value, origin) {
  const url = parse(value)
  return !!url && ['https:', 'ws:', 'wss:'].includes(url.protocol) && 'https://' + url.host === origin
}

function syncHeaders(session, origin, language) {
  session.webRequest.onBeforeSendHeaders((details, done) => {
    const headers = details.requestHeaders
    if (workspaceRequest(details.url, origin())) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'accept-language') delete headers[key]
      }
      headers['Accept-Language'] = acceptLanguage(language())
    }
    return done({ requestHeaders: headers })
  })
}

function themePayload(theme) {
  return { source: theme.themeSource, dark: theme.shouldUseDarkColors }
}

module.exports = { systemLanguage, acceptLanguage, workspaceRequest, syncHeaders, themePayload }
