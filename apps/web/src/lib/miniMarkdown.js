// A deliberately tiny markdown parser for AI replies.
//
// Why not a markdown library + dangerouslySetInnerHTML? Model output is
// untrusted text (a shopper can ask the model to write anything, including
// <script> or a javascript: link). This parser never produces HTML: it returns
// plain data that React renders as text and elements, so nothing a reply
// contains can run as code. It supports only what the prompts ask for:
//   "## heading", "- bullet", simple "| tables |", **bold**, and [links](/internal/paths).
// Anything else stays plain text.

// Only same-site paths become links. "//evil.com" and "javascript:" don't.
export function isSafeInternalPath(href) {
  return typeof href === 'string' && /^\/(?!\/)[\w\-./?=&%#,]*$/.test(href)
}

/** "a **b** [c](/d)" -> [{type:'text'}, {type:'bold'}, {type:'link'}] */
export function parseInline(text) {
  const parts = []
  const pattern = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push({ type: 'text', text: text.slice(last, match.index) })
    if (match[1] !== undefined) {
      parts.push({ type: 'bold', text: match[1] })
    } else if (isSafeInternalPath(match[3])) {
      parts.push({ type: 'link', text: match[2], href: match[3] })
    } else {
      parts.push({ type: 'text', text: match[2] }) // keep the words, drop the unsafe link
    }
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) })
  return parts
}

const isTableRow = (line) => line.startsWith('|') && line.endsWith('|') && line.length > 1
const isSeparatorRow = (line) => /^\|(\s*:?-{2,}:?\s*\|)+$/.test(line)
const splitCells = (line) => line.slice(1, -1).split('|').map((cell) => parseInline(cell.trim()))

/** Split a reply into blocks: headings, bullet lists, tables and paragraphs. */
export function parseBlocks(markdown = '') {
  const blocks = []
  let paragraph = []
  let list = null
  let table = null

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join(' ')) })
    paragraph = []
  }
  const flushList = () => {
    if (list) blocks.push(list)
    list = null
  }
  const flushTable = () => {
    if (table) blocks.push(table)
    table = null
  }

  for (const raw of markdown.split('\n')) {
    const line = raw.trim()
    if (!line) {
      flushParagraph()
      flushList()
      flushTable()
      continue
    }
    if (isTableRow(line)) {
      flushParagraph()
      flushList()
      if (!table) table = { type: 'table', header: splitCells(line), rows: [] }
      else if (!isSeparatorRow(line)) table.rows.push(splitCells(line))
      continue
    }
    flushTable()
    // Models sometimes write "**## Notes**"; treat it as the heading it meant.
    const heading = line.replace(/^\*\*(#{1,4}\s.*?)\*\*$/, '$1').match(/^#{1,4}\s+(.*)$/)
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/)
    if (heading) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'heading', inline: parseInline(heading[1]) })
    } else if (bullet) {
      flushParagraph()
      list ??= { type: 'list', items: [] }
      list.items.push(parseInline(bullet[1]))
    } else {
      flushList()
      paragraph.push(line)
    }
  }
  flushParagraph()
  flushList()
  flushTable()
  return blocks
}
