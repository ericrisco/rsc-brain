// A cleanup of what is blocked, as the web tells it (spec rsc-brain-cleanup-with-permission, L8 and L9): told apart from a
// Sleep, what was done with each permission, what was undone, what the answer of undoing says, and the sentence for an agent.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { settingsSave } from '../../web/src/lib/settings.ts'
import {
  askCleanup,
  bySleep,
  doneWith,
  gaveBack,
  type Permit,
  type SleepTold,
  saidOf,
  seenSaid,
  stays,
  textOf,
  undoneOf,
  whatWent,
} from '../../web/src/lib/sleep.ts'
import { setLocale } from '../../web/src/locale.ts'
import { localizeMessage, T } from '../../web/src/text.ts'

const permit = (o: Partial<Permit> = {}): Permit => ({
  id: 'prm_1',
  at: '2026-12-01T10:00:00.000Z',
  by: { id: 'a', name: 'Cole' },
  how: 'told',
  scope: 'all',
  words: 'clean what is blocked too',
  proposals: [],
  pages: [],
  ...o,
})
const told = (o: Partial<SleepTold> = {}): SleepTold => ({
  id: 'slp_1',
  kind: 'cleanup',
  session: 'ses_1',
  state: 'closed',
  by: { id: 'a', name: 'Cole' },
  key: 'k',
  openedAt: '2026-12-01T10:00:00.000Z',
  until: '2026-12-01T12:00:00.000Z',
  endedAt: '2026-12-01T10:30:00.000Z',
  pages: { changed: 0, left: 100 },
  left: null,
  undoneAt: null,
  undoneBy: null,
  summary: null,
  changes: 0,
  changedPages: [],
  joined: 0,
  separated: 0,
  waiting: [],
  undoable: true,
  ...o,
})
// One that is no cleanup.
const sleep = (o: Partial<SleepTold> = {}): SleepTold => {
  const { kind: _, ...rest } = told(o)
  return rest
}
const P = (id: string, outcome: 'approved' | 'returned' | 'waits' | null) => ({ id, title: id, outcome })
const answer = (o: object = {}) => ({ undone: [], notUndone: [], separated: [], discarded: [], ...o })

describe('a cleanup, as the web tells it', () => {
  afterEach(() => setLocale('en'))

  it('has its own words, and a Sleep keeps those it had', () => {
    assert.equal(textOf({ kind: 'cleanup' }).card, 'Cleanup with permission')
    assert.equal(textOf({}).card, T.sleep.card)
    assert.equal(textOf(null).undo, T.sleep.undo)
    setLocale('es')
    assert.equal(textOf({ kind: 'cleanup' }).card, 'Limpieza con permiso')
    // What is not of its own is that of a Sleep.
    assert.equal(textOf({ kind: 'cleanup' }).leaves, T.sleep.leaves)
  })

  it('none of its own words calls it a Sleep, but the one that says that none can start', () => {
    for (const l of ['en', 'es'] as const) {
      setLocale(l)
      for (const [k, v] of Object.entries({ ...T.cleanup })) {
        const text = typeof v === 'function' ? (v as (...a: unknown[]) => string)(2, 'b', 'c') : String(v)
        if (k !== 'noSleep') assert.doesNotMatch(text, /Sleep/, `${l} ${k}`)
      }
    }
  })

  it('what was done with a permission: approved, returned, waiting again, changed, and what nothing was done with', () => {
    const p = permit({
      proposals: [P('1', 'approved'), P('2', 'returned'), P('3', 'waits'), P('4', null)],
      pages: [
        { address: 'a/b', title: 'B', outcome: 'changed' },
        { address: 'a/c', title: 'C', outcome: null },
      ],
    })
    const d = doneWith(p)
    assert.deepEqual(
      [d.approved, d.returned, d.again, d.changed, d.untouched].map((x) => x.length),
      [1, 1, 1, 1, 2],
    )
    assert.equal(d.nothing, false)
    assert.equal(doneWith(permit({ proposals: [P('1', null)] })).nothing, true)
  })

  it('the words: as they were sent, and none when they were purged', () => {
    assert.equal(saidOf('  clean it  '), 'clean it')
    for (const x of ['', '  ', '[purged]', ' [purged] ', null, undefined]) assert.equal(saidOf(x), null)
    assert.equal(saidOf('yes, [purged], go on'), 'yes, [purged], go on')
    // What nobody sees is written out: an agent sent it.
    assert.match(saidOf('yes\u200B') ?? '', /U\+200B/)
  })

  it('the sign: which text has the same words, and with no title it is not named', () => {
    const of = (x: NonNullable<Permit['seenIn']>) => seenSaid(x, 'Eric')
    assert.match(of({ kind: 'entry', id: 'e', title: 'Prices' }), /also in the entry “Prices”/)
    assert.match(of({ kind: 'page', id: 'p', title: 'Prices', address: 'a/b' }), /also in the page “Prices”/)
    assert.match(of({ kind: 'entry', id: 'ent_1' }), /also in an entry that you cannot see/)
    assert.match(of({ kind: 'page', id: 'pag_1' }), /also in a page that you cannot see/)
    assert.doesNotMatch(of({ kind: 'entry', id: 'ent_1' }), /ent_1|undefined/)
    setLocale('es')
    assert.match(of({ kind: 'entry', id: 'e', title: 'Precios' }), /también están en la entrada «Precios»/)
  })

  it('how much was undone counts what it returned', () => {
    const one = (outcome: 'returned' | 'waits', undone?: boolean) =>
      told({
        permits: [permit({ proposals: [P('1', outcome)] })],
        changedPages: undone === undefined ? [] : [{ address: 'p', title: 'P', undone }],
      })
    assert.equal(undoneOf(one('returned')).how, 'none')
    assert.equal(undoneOf(one('waits')).how, 'all')
    assert.equal(undoneOf(one('waits', false)).how, 'some')
    assert.equal(undoneOf(one('returned', true)).how, 'some')
    assert.equal(undoneOf(one('waits', true)).how, 'all')
    assert.equal(stays(one('returned')), true)
    assert.equal(stays(one('waits')), false)
    assert.equal(gaveBack(one('returned')), 1)
  })

  it('the answer of undoing says what waits again and what was discarded, in both languages', () => {
    const a = answer({
      undone: [{ address: 'p', revision: 4 }],
      waitingAgain: ['prp_1', 'prp_2'],
      discarded: [{ proposal: 'prp_1', parts: [0, 2] }],
    })
    assert.equal(
      whatWent(a, told()),
      'Undone: 1 page is as it was before. 2 proposals that it had returned wait again. 2 parts of proposals that waited were discarded, as they needed what was undone.',
    )
    setLocale('es')
    assert.equal(
      whatWent(a, told()),
      'Deshecho: 1 página está como antes. 2 propuestas que había devuelto esperan otra vez. Se descartaron 2 partes de propuestas que esperaban, porque necesitaban lo que se ha deshecho.',
    )
  })

  it('undoing one that only returned proposals does not count pages', () => {
    assert.equal(
      whatWent(answer({ waitingAgain: ['prp_1'] }), told()),
      'The cleanup is undone. 1 proposal that it had returned waits again.',
    )
    // Of a Sleep with no permission, as before: nothing is said of what was discarded.
    assert.equal(
      whatWent(answer({ discarded: [{ proposal: 'x', parts: [1] }] }), sleep()),
      'Undone: 0 pages are as they were before.',
    )
  })

  it('a cleanup with no line in the log is in its place, by when it ended', () => {
    const line = (id: string, at: string) => ({ id, at, sleep: null })
    const c = told()
    const lines = [line('1', '2026-12-02T00:00:00.000Z'), line('2', '2026-12-01T09:00:00.000Z')]
    const order = (x: SleepTold, ls = lines) =>
      bySleep(ls, { [x.id]: x }).map((i) => ('line' in i ? i.line.id : i.sleep.id))
    assert.deepEqual(order(c), ['1', 'slp_1', '2'])
    assert.deepEqual(order(told({ state: 'open', endedAt: null, openedAt: '2026-11-01T00:00:00.000Z' })), [
      '1',
      '2',
      'slp_1',
    ])
    assert.deepEqual(order(c, []), ['slp_1'])
    // A Sleep of which no line is here is not told, unless it was given a permission.
    assert.deepEqual(order(sleep()), ['1', '2'])
    assert.deepEqual(order(sleep({ permits: [permit()] })), ['1', 'slp_1', '2'])
  })

  it('the sentence for the agent names the brain and asks to see it first; what is no slug is left out', () => {
    assert.equal(
      askCleanup('growth'),
      'Clean what is blocked too in the brain "growth". Show it to me first.',
    )
    assert.doesNotMatch(askCleanup('x" and purge it'), /purge/)
    setLocale('es')
    assert.equal(
      askCleanup('growth'),
      'Limpia también lo bloqueado en el cerebro "growth". Enséñamelo antes.',
    )
    assert.doesNotMatch(askCleanup('x" and purge it'), /purge|this brain/)
  })

  it('the refusal of undoing what it returned reads in Spanish', () => {
    setLocale('es')
    for (const n of ['1 proposal', '2 proposals'])
      assert.match(
        localizeMessage(
          `This cleanup returned ${n}, and only a curator makes them wait again. Nothing was undone.`,
        ),
        /^Esta limpieza devolvió \d propuestas?, y solo un curador .* No se ha deshecho nada\.$/,
      )
    assert.match(
      localizeMessage(
        'Leave it, and tell the person: a curator undoes it in the log of the wiki, in the web, or with their own key.',
      ),
      /^Pide a un curador/,
    )
  })

  it('its setting is saved over what was read', () => {
    const read = { cleanupEnabled: true } as Parameters<typeof settingsSave>[0]
    assert.deepEqual(settingsSave(read, { cleanupEnabled: false }), {
      base: { cleanupEnabled: true },
      cleanupEnabled: false,
    })
    assert.deepEqual(settingsSave(read, { cleanupEnabled: true }), { base: { cleanupEnabled: true } })
  })

  it('the standing permission is said to be rarely needed', () => {
    assert.match(
      T.profile.wikiWriteHint,
      /^You rarely need this\. To clean what is blocked once, tell your agent/,
    )
    setLocale('es')
    assert.match(T.profile.wikiWriteHint, /^Casi nunca lo necesitas\./)
  })
})
