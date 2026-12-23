// The metadata at the start of a text (spec web-decidir-brain-factory, B3): taken apart when it is metadata, and only then.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { splitFront } from '../../web/src/lib/front.ts'

it('metadata at the start is taken apart; the text starts at its own first line', () => {
  const text =
    '---\ntype: lessons\ntitle: Lessons: the first\ntags: [a, b]\nmeta:\n  type: x\n---\n\n# Lessons\n\nOne.'
  assert.deepEqual(splitFront(text), {
    front: 'type: lessons\ntitle: Lessons: the first\ntags: [a, b]\nmeta:\n  type: x',
    body: '# Lessons\n\nOne.',
  })
  assert.deepEqual(splitFront('---\r\ntype: x\r\n---\r\nText.'), { front: 'type: x', body: 'Text.' })
  assert.deepEqual(splitFront('---\ntype: x\n---'), { front: 'type: x', body: '' })
  assert.deepEqual(splitFront('---\ntags:\n- a\n- b\n---\nText.').body, 'Text.')
})

it('a text that starts with a rule, or never closes it, stays whole', () => {
  for (const text of [
    'Plain.',
    '---\nJust a rule before some words.\n---\nMore.',
    '---\ntype: x\nand then words that are no metadata\n---\nMore.',
    '---\ntype: x\nno end',
    '---\n---\nNothing between.',
    'Text.\n---\ntype: x\n---\n',
    '',
  ])
    assert.deepEqual(splitFront(text), { front: null, body: text })
})

it('a very long text is taken apart at once', () => {
  const long = `---\n${'key: value\n'.repeat(50_000)}`
  const t = performance.now()
  splitFront(long)
  splitFront(`---\n${' '.repeat(200_000)}`)
  assert.ok(performance.now() - t < 500)
})
