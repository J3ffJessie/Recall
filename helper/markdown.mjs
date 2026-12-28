// The Markdown export, and the file format used by `recall edit`.
import { RecallError } from './store.mjs'

const localDay = iso => {
  const date = new Date(iso)
  const pad = number => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export const day = localDay

function sourceLine(source) {
  if (/^https?:\/\//i.test(source) && URL.canParse(source)) return `Source: <${new URL(source).href}>`
  // As code, so that nothing in it can turn into a link.
  const fence = '`'.repeat(1 + Math.max(0, ...(source.match(/`+/g) ?? []).map(run => run.length)))
  const pad = source.includes('`') ? ' ' : ''
  return `Source: ${fence}${pad}${source}${pad}${fence}`
}

// The marker delimits entries, because the text may hold headings of its own.
export function exportEntries(entries) {
  return entries.map(entry => {
    const facts = []
    if (entry.tags.length) facts.push('Tags: ' + entry.tags.map(tag => '#' + tag).join(' '))
    if (entry.source) facts.push(sourceLine(entry.source))
    if (entry.shareable) facts.push('Shareable: yes')
    return [
      `<!-- recall:${entry.id} -->`,
      `## ${localDay(entry.created_at)} ${entry.type}`,
      ...(facts.length ? ['', facts.join('  \n')] : []),
      '',
      entry.text,
      ''
    ].join('\n')
  }).join('\n')
}

export function toEditFile(entry) {
  return `type: ${entry.type}
tags: ${entry.tags.join(', ')}
source: ${entry.source ?? ''}
shareable: ${entry.shareable ? 'yes' : 'no'}
---
${entry.text}
`
}

export function parseEditFile(content) {
  const bad = message => new RecallError('INVALID', message)
  const split = /^---[ \t]*\r?\n/m.exec(content)
  if (!split) throw bad('The line with --- between the header and the text is missing.')
  const fields = {}
  for (const line of content.slice(0, split.index).split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^(type|tags|source|shareable):(.*)$/.exec(line)
    if (!match) throw bad(`Unknown header line: ${line}`)
    fields[match[1]] = match[2].trim()
  }
  for (const name of ['type', 'tags', 'source', 'shareable']) {
    if (!(name in fields)) throw bad(`The header line "${name}:" is missing.`)
  }
  if (!['yes', 'no'].includes(fields.shareable)) throw bad('shareable must be yes or no.')
  return {
    ...fields,
    shareable: fields.shareable === 'yes',
    // toEditFile ends the text with one newline, which is not part of it.
    text: content.slice(split.index + split[0].length).replace(/\r?\n$/, '')
  }
}
