import { describe, expect, it } from 'vitest'
import { isSafeInternalPath, parseBlocks, parseInline } from './miniMarkdown.js'

describe('miniMarkdown', () => {
  it('parses bold and internal links', () => {
    expect(parseInline('Try **WELCOME10** on the [Linen Shirt](/products/pure-linen-shirt).')).toEqual([
      { type: 'text', text: 'Try ' },
      { type: 'bold', text: 'WELCOME10' },
      { type: 'text', text: ' on the ' },
      { type: 'link', text: 'Linen Shirt', href: '/products/pure-linen-shirt' },
      { type: 'text', text: '.' },
    ])
  })

  it('never turns external or script links into links', () => {
    for (const href of ['javascript:alert(1)', 'https://evil.example', '//evil.example', 'data:text/html,x', '/x"onmouseover']) {
      expect(isSafeInternalPath(href)).toBe(false)
    }
    expect(parseInline('[click](javascript:alert(1))')[0]).toEqual({ type: 'text', text: 'click' })
    expect(isSafeInternalPath('/c/linen-shirts?sort=popular')).toBe(true)
  })

  it('keeps HTML as plain text (React escapes it)', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([{ type: 'text', text: '<img src=x onerror=alert(1)>' }])
  })

  it('groups headings, bullet lists and paragraphs', () => {
    const blocks = parseBlocks('## Summary\nAll good.\nStill good.\n\n- one\n- **two**\n1. three\n\nEnd')
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'paragraph'])
    expect(blocks[1].inline).toEqual([{ type: 'text', text: 'All good. Still good.' }])
    expect(blocks[2].items).toHaveLength(3)
  })
})

describe('miniMarkdown tolerance', () => {
  it('treats a bold-wrapped heading as a heading', () => {
    expect(parseBlocks('**## Notes**')[0]).toEqual({ type: 'heading', inline: [{ type: 'text', text: 'Notes' }] })
  })
})

describe('miniMarkdown tables', () => {
  it('parses a pipe table with header, separator and rows', () => {
    const [table, after] = parseBlocks('| Product | Qty |\n|---|:--:|\n| [Tee](/products/tee) | 50 |\n| **Hoodie** | 30 |\nDone')
    expect(table.type).toBe('table')
    expect(table.header).toEqual([[{ type: 'text', text: 'Product' }], [{ type: 'text', text: 'Qty' }]])
    expect(table.rows).toHaveLength(2)
    expect(table.rows[0][0]).toEqual([{ type: 'link', text: 'Tee', href: '/products/tee' }])
    expect(after.type).toBe('paragraph')
  })
})

import { recentForApi } from './assistant.js'

describe('recentForApi', () => {
  it('sends at most 12 messages, starting with a user message', () => {
    const transcript = Array.from({ length: 15 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}`, extra: 1 }))
    const recent = recentForApi(transcript)
    expect(recent.length).toBeLessThanOrEqual(12)
    expect(recent[0].role).toBe('user')
    expect(recent.at(-1)).toEqual({ role: 'user', content: 'm14' })
  })
})
