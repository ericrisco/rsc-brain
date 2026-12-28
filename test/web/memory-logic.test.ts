// The candidates and the most useful of Memory use, in words, in both languages (spec learning-memory A5, CA-E7).
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { notAllOf, usefulness } from '../../web/src/lib/memory.ts'
import { locale } from '../../web/src/locale.ts'
import { T } from '../../web/src/text.ts'

afterEach(() => {
  locale.value = 'en'
})
const list = (count: number, shown = Math.min(count, 20)) => ({
  count,
  items: Array.from({ length: shown }, (_, i) => ({
    id: `ent_${i}`,
    title: `Entry ${i}`,
    type: 'learning',
    for: '4.00',
    against: '1.00',
    usefulness: 1.6,
    sessions: 6,
  })),
})

test('only when there are more than those listed does it say how many are shown', () => {
  assert.equal(notAllOf(list(0)), null)
  assert.equal(notAllOf(list(20)), null)
  assert.equal(notAllOf(list(21)), 'The most useful are shown: 20 of 21.')
  locale.value = 'es'
  assert.equal(notAllOf(list(21)), 'Se muestran las más útiles: 20 de 21.')
})

test('usefulness has two decimals at most, written as each language does', () => {
  assert.equal(usefulness(1.5), 'usefulness 1.5 of 2')
  assert.equal(usefulness(1.636), 'usefulness 1.64 of 2')
  locale.value = 'es'
  assert.equal(usefulness(1.636), 'utilidad 1,64 de 2')
})

test('the words of both lists are in Spanish too, and the sessions agree in number', () => {
  const m = T.memory
  assert.deepEqual([m.usedIn(1), m.usedIn(3)], ['used in 1 session', 'used in 3 sessions'])
  const words = () => [
    m.candidates,
    m.candidatesAbout,
    m.candidatesHow,
    m.noCandidates,
    m.mostUseful,
    m.mostUsefulAbout,
    m.noMostUseful,
  ]
  const english = words()
  locale.value = 'es'
  assert.deepEqual([m.usedIn(1), m.usedIn(3)], ['usada en 1 sesión', 'usada en 3 sesiones'])
  for (const [i, x] of words().entries()) assert.notEqual(x, english[i])
})
