const { locales, negotiate } = require('../shared/i18n')
const { payload } = require('../shared/theme')
const { parse, workspaceOrigin } = require('./security')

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
  if (url?.protocol === 'http:') return url.origin === origin && workspaceOrigin(origin) === origin
  return !!url && ['https:', 'ws:', 'wss:'].includes(url.protocol) && 'https://' + url.host === origin
}

// Pages of other sites embedded in the workspace must not act with the Core token.
function workspaceFrame({ resourceType, frame }, origin) {
  if (resourceType === 'mainFrame' || !frame) return true
  try { return frame.origin === origin } catch { return false }
}

function syncHeaders(session, origin, language, token = () => null, observe = () => {}) {
  let sent
  session.webRequest.onBeforeSendHeaders((details, done) => {
    const headers = details.requestHeaders
    const authorization = Object.keys(headers).find(key => key.toLowerCase() === 'authorization')
    if (!workspaceRequest(details.url, origin())) {
      // A redirect must not carry the Core token to another origin.
      if (sent && headers[authorization] === sent) delete headers[authorization]
      return done({ requestHeaders: headers })
    }
    if (authorization && workspaceFrame(details, origin())) observe(details, headers[authorization])
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'accept-language') delete headers[key]
    }
    headers['Accept-Language'] = acceptLanguage(language())
    function finish(value) {
      if (value) headers.Authorization = sent = 'Bearer ' + value
      return done({ requestHeaders: headers })
    }
    const value = authorization || !workspaceFrame(details, origin()) ? null : token()
    return value instanceof Promise ? value.then(finish, () => finish(null)) : finish(value)
  })
}

function themePayload(theme, value) {
  return payload(theme, value)
}

module.exports = { systemLanguage, acceptLanguage, workspaceRequest, syncHeaders, themePayload }
