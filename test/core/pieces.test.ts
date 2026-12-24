// Spec learning-memory D4: a long text is cut where its headings, its paragraphs or its sentences end, nothing of it is lost,
// and each piece says under which headings it is.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { piecesOf, sentOf, WHOLE } from '../../src/domain/pieces.ts'

const para = (n: number, word = 'word') => `${`${word} `.repeat(n).trim()}.`

describe('a long text in pieces', () => {
  it('nothing is lost, whatever the text is like, and no piece is over its size', () => {
    const texts = [
      '',
      '   \n\n',
      'x'.repeat(9000),
      `${'😀'.repeat(3000)}`,
      para(3000),
      Array.from({ length: 80 }, (_, i) => para(30 + i)).join('\n\n'),
      Array.from({ length: 300 }, (_, i) => `## Head ${i}\n\nShort.`).join('\n\n'),
      Array.from({ length: 200 }, (_, i) => `# Only ${i}`).join('\n'),
      `# One\n\n${para(900)}\n\n## Two\n${para(20)}\n### Three\n\n${para(700)}\n`,
      `Intro.\r\n\r\n# One\r\n\r\n${para(900)}\r\n`,
      `\`\`\`\n# not a heading\n${para(600)}\n\`\`\`\n\n# Yes\n\n${para(500)}`,
      `| a | b |\n${'| 1 | 2 |\n'.repeat(900)}`,
    ]
    for (const body of texts) {
      const pieces = piecesOf(body)
      let at = 0
      for (const p of pieces) {
        assert.equal(body.slice(p.from, p.from + p.text.length), p.text)
        assert.equal(body.slice(at, p.from).trim(), '', 'only blanks between two pieces')
        assert.ok(p.text.length <= 2000 && p.text.trim() !== '', `${p.text.length}`)
        assert.ok(!/[\ud800-\udbff]$/.test(p.text), 'half a character')
        at = p.from + p.text.length
      }
      assert.equal(body.slice(at).trim(), '')
      // Not so many that a text of 120 000 characters is hundreds of them.
      assert.ok(pieces.length <= Math.ceil(body.length / 700) + 1, `${pieces.length} of ${body.length}`)
    }
  })

  it('a piece ends where a heading begins, says under which ones it is, and never leaves a heading alone', () => {
    const body = `# Leave\n\n${para(160)}\n\n## Notice\n\n${para(160, 'notice')}\n\n# Pay\n\n## Extra\n\n${para(200, 'extra')}`
    const got = piecesOf(body)
    assert.deepEqual(
      got.map((p) => [p.text.split('\n')[0], p.under]),
      [
        ['# Leave', ['Leave']],
        ['## Notice', ['Leave', 'Notice']],
        ['# Pay', ['Pay', 'Extra']],
      ],
    )
  })

  it('a paragraph goes whole when it can, and a long one ends in a sentence', () => {
    const body = [para(200, 'one'), para(300, 'three'), para(100, 'two')].join('\n\n')
    assert.ok(piecesOf(body).every((p) => p.text.trimEnd().endsWith('.')))
    const long = Array.from({ length: 100 }, (_, i) => `Sentence number ${i} says something.`).join(' ')
    for (const p of piecesOf(long)) assert.ok(p.text.trimEnd().endsWith('.'), p.text.slice(-40))
  })

  it('what looks like a heading inside code is code', () => {
    const body = `# Real\n\n\`\`\`sh\n# a comment\n${'echo 1\n'.repeat(120)}\`\`\`\n\n${para(300)}`
    assert.deepEqual([...new Set(piecesOf(body).flatMap((p) => p.under))], ['Real'])
  })

  it('no text takes long, however hostile: each search that shows a long one cuts it', () => {
    const n = 120_000
    for (const body of [
      `# quartz${' '.repeat(n)}x`,
      `#${' '.repeat(n)}a\u2028b`,
      `# ${'#'.repeat(n)}x`,
      `# ${'# '.repeat(n / 2)}x`,
      `${' '.repeat(n)}\`\`\``,
      '# a\n'.repeat(n / 4),
      '\n'.repeat(n),
      'x'.repeat(n),
    ]) {
      const t = performance.now()
      for (let i = 0; i < 5; i++) piecesOf(body)
      assert.ok(performance.now() - t < 1000, `${body.slice(0, 12)}: ${performance.now() - t} ms`)
    }
  })

  it('a heading is read without what closes it; one with nothing under it is not said to be about the last', () => {
    const under = (body: string) => piecesOf(body)[0]?.under
    assert.deepEqual(under('## Pay ##  \n\nText.'), ['Pay'])
    assert.deepEqual(under('# C#\r\n\r\nText.'), ['C'])
    assert.deepEqual(under('#hashtag is not one'), [])
    assert.deepEqual(under(Array.from({ length: 5 }, (_, i) => `# Chapter ${i}`).join('\n')), [])
  })

  it('nothing that is sent ends in half a character', () => {
    const emoji = `a${'😀'.repeat(2000)}`
    for (const t of [
      { title: emoji, summary: emoji, body: `# ${emoji}\n\n${para(900)}` },
      { title: 'T', summary: emoji, body: '' },
    ])
      for (const x of sentOf(t)) for (const line of x.split('\n')) assert.ok(!/[\ud800-\udbff]$/.test(line))
  })

  it('a short text is sent as it always was; a long one, each piece with its title and its headings', () => {
    assert.deepEqual(sentOf({ title: 'T', body: 'b' }), ['T\nb'])
    assert.deepEqual(sentOf({ title: 'T', summary: '', body: 'b' }), ['T\n\nb'])
    const most = 'x'.repeat(WHOLE - 2)
    assert.deepEqual(sentOf({ title: 'T', body: most }), [`T\n${most}`])
    const sent = sentOf({
      title: 'T',
      summary: 'S',
      body: `# Leave\n\n${para(300)}\n\n## Notice\n\n${para(300)}`,
    })
    assert.ok(sent.length >= 2)
    assert.ok(sent.every((x) => x.startsWith('T\n')))
    assert.ok(sent[0]?.startsWith('T\nS\n# Leave'))
    assert.ok(sent.at(-1)?.startsWith('T\nLeave › Notice\n'))
    // A page of nothing but a long summary has one.
    assert.equal(sentOf({ title: 'T', summary: 'y'.repeat(4000), body: '' }).length, 1)
  })
})
