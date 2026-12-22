const { parse } = require('./security')

function contextMenu(t, contents, params, clipboard) {
  const items = []
  for (const word of params.dictionarySuggestions || []) {
    items.push({ label: word, click: () => contents.replaceMisspelling(word) })
  }
  if (items.length) items.push({ type: 'separator' })
  for (const role of ['cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll']) {
    const flag = role === 'pasteAndMatchStyle' ? 'paste' : role
    items.push({ role, label: t(role), enabled: !!params.editFlags['can' + flag[0].toUpperCase() + flag.slice(1)] })
  }
  const link = parse(params.linkURL)
  if (link && ['https:', 'http:', 'mailto:'].includes(link.protocol)) {
    items.push({ label: t('copyLink'), click: () => clipboard.writeText(link.href) })
  }
  return items
}
module.exports = { contextMenu }
