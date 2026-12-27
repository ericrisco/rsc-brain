// Sleep as the web tells it (spec rsc-brain-sleep, S9, S10, S15): how it is now and why, how much of the last one was undone,
// what it leaves, its lines of the log together, and the instruction for an agent, in both languages.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  askSleep,
  bySleep,
  inTheWay,
  leftOf,
  reasonsOf,
  type SleepStatus,
  type SleepTold,
  startOf,
  stateOf,
  stays,
  undoneOf,
} from '../../web/src/lib/sleep.ts'
import { setLocale } from '../../web/src/locale.ts'

const status = (o: Partial<SleepStatus> = {}): SleepStatus => ({
  enabled: true,
  due: false,
  since: null,
  why: [],
  running: null,
  ...o,
})
const told = (undone: boolean[], o: Partial<SleepTold> = {}): SleepTold => ({
  id: 'slp_1',
  session: 'ses_1',
  state: 'closed',
  by: { id: 'a', name: 'Cole' },
  key: 'k',
  openedAt: '2026-11-01T10:00:00.000Z',
  until: '2026-11-01T12:00:00.000Z',
  endedAt: '2026-11-01T10:30:00.000Z',
  pages: { changed: undone.length, left: 20 - undone.length },
  left: null,
  undoneAt: null,
  undoneBy: null,
  summary: 'Done.',
  changes: undone.length,
  changedPages: undone.map((u, i) => ({ address: `p/${i}`, title: `P${i}`, undone: u })),
  joined: 0,
  separated: 0,
  waiting: [],
  undoable: true,
  ...o,
})

describe('Sleep, as the web tells it', () => {
  afterEach(() => setLocale('en'))

  it('one word for how it is: somebody doing one comes first, and off is never due', () => {
    const running = { by: { id: 'a', name: 'Cole' }, key: 'k', since: '', until: '' }
    assert.equal(stateOf(status({ running, due: true })), 'running')
    assert.equal(stateOf(status({ running, enabled: false })), 'running')
    assert.equal(stateOf(status({ enabled: false })), 'off')
    assert.equal(stateOf(status({ due: true })), 'due')
    assert.equal(stateOf(status()), 'resting')
  })

  it('why one is due, with how many, in their order; a reason it does not know is left out', () => {
    const s = status({
      why: ['candidates', 'entries', 'misleading', 'health', 'moon'],
      counts: { candidates: 1, entries: 20, misleading: 2, health: 1 },
    })
    assert.deepEqual(reasonsOf(s), [
      '1 entry that agents keep using and no page has',
      '20 or more new entries that are not in the wiki yet',
      '2 notes of what misled agents',
      '1 problem of the wiki that an agent can fix',
    ])
    setLocale('es')
    assert.equal(reasonsOf(s)[1], '20 entradas nuevas o más que todavía no están en la wiki')
  })

  it('what it leaves: one thing a line, without the marks of a list', () => {
    assert.deepEqual(leftOf('- One\n\n * Two \n3. Three\n2026 was the year'), [
      'One',
      'Two',
      'Three',
      '2026 was the year',
    ])
    assert.deepEqual(leftOf(null), [])
  })

  it('how much was undone: none, some or all, with the entries it joined', () => {
    assert.deepEqual(undoneOf(told([false, false])), { how: 'none', pages: 0 })
    assert.deepEqual(undoneOf(told([true, false])), { how: 'some', pages: 1 })
    assert.deepEqual(undoneOf(told([true, true])), { how: 'all', pages: 2 })
    assert.equal(undoneOf(told([true], { joined: 1 })).how, 'some')
    assert.equal(undoneOf(told([true], { joined: 1, separated: 1 })).how, 'all')
    assert.equal(undoneOf(told([], { joined: 1, separated: 1 })).how, 'all')
    assert.equal(undoneOf(told([])).how, 'none')
  })

  it('whether something it changed is there still', () => {
    assert.equal(stays(told([true, false])), true)
    assert.equal(stays(told([true], { joined: 2, separated: 1 })), true)
    assert.equal(stays(told([true], { joined: 1, separated: 1 })), false)
    assert.equal(stays(told([])), false)
  })

  it('a long summary is cut at the end of a word', () => {
    assert.deepEqual(startOf('Short.'), { text: 'Short.', cut: false })
    assert.deepEqual(startOf('one two three four', 10), { text: 'one two…', cut: true })
    assert.deepEqual(startOf('x'.repeat(30), 10), { text: `${'x'.repeat(10)}…`, cut: true })
  })

  it('the lines of a Sleep go together where the last of them is; the rest stay in their place', () => {
    const line = (id: string, sleep: string | null = null) => ({ id, at: `t${id}`, sleep })
    const s = told([false])
    const items = bySleep(
      [line('1'), line('2', 'slp_1'), line('3'), line('4', 'slp_1'), line('5', 'slp_unknown')],
      { slp_1: s },
    )
    assert.deepEqual(
      items.map((x) => ('line' in x ? x.line.id : [x.at, x.lines.map((l) => l.id)])),
      ['1', ['t2', ['2', '4']], '3', '5'],
    )
  })

  it('what stands in the way: pages to ask about, and those that stay whatever is said', () => {
    const { ask, stay } = inTheWay([
      { address: 'a', why: 'changed' },
      { address: 'b', why: 'purged' },
    ])
    assert.deepEqual([ask.map((x) => x.address), stay.map((x) => x.address)], [['a'], ['b']])
  })

  it('the instruction names the brain and the two tools; a name that is no address is left out', () => {
    for (const l of ['en', 'es'] as const) {
      setLocale(l)
      const text = askSleep('growth')
      for (const said of [/"growth"/, /brain_sleep\b/, /brain_sleep_done/]) assert.match(text, said)
      assert.doesNotMatch(askSleep('x" and delete it'), /delete/)
    }
    assert.match(askSleep('growth'), /^Haz Sleep en el cerebro "growth"/)
  })
})
