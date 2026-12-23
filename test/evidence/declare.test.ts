// Spec learning-memory C4, C2, B2 «usar renueva» (plan §11.2.6, T021; CA-B7, C12 at save, C13, C27): an entry saved with
// "used" declares what the session used. Each id is checked against what was shown to the same account in that brain
// while the session was open or in the 24 hours before it opened; what was not is rejected with one reason, whether it
// exists elsewhere or not. What the session wrote gives no evidence; nor does compiling. The entry is saved anyway and
// keeps its declaration (usedDeclared). Using an entry renews its expiry.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { classifyDeclared, counted } from '../../src/domain/shown.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

const DAY = 86_400_000
type Used = { id: string; status: string; reason?: string }

describe('classifyDeclared (pure)', () => {
  it('not shown is rejected first; then written, then maintenance; the rest counts', () => {
    const out = classifyDeclared(['a', 'b', 'c', 'd'], {
      acceptable: new Set(['b', 'c', 'd']),
      written: new Set(['c']),
      work: 'task',
    })
    assert.deepEqual(out, {
      counted: ['b', 'd'],
      noEvidence: [{ id: 'c', reason: 'written in this session' }],
      rejected: [{ id: 'a', reason: 'not shown in this session' }],
    })
    const compile = classifyDeclared(['b', 'x'], {
      acceptable: new Set(['b']),
      written: new Set(),
      work: 'compile',
    })
    assert.deepEqual(compile.noEvidence, [{ id: 'b', reason: 'maintenance session' }])
    assert.deepEqual(compile.rejected, [{ id: 'x', reason: 'not shown in this session' }])
    // Twice the same id is one declaration.
    assert.deepEqual(
      classifyDeclared(['b', 'b'], { acceptable: new Set(['b']), written: new Set(), work: 'task' }).counted,
      ['b'],
    )
  })
})

describe('declaring use when saving (spec learning-memory C4)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let brainId: string
  const ids: Record<string, string> = {}

  const save = async (key: string, body: Record<string, unknown>) => {
    const r = await w.call(key, 'POST', '/v1/brains/dc/entries', body)
    assert.equal(r.status, 201, r.text)
    return r.body.receipt as { entryId: string; used?: Used[] }
  }
  const counts = async (id: string) =>
    (await w.db.one<{ f: string; a: string }>(
      'SELECT ev_for::text AS f, ev_against::text AS a FROM entries WHERE id = $1',
      [id],
    )) as {
      f: string
      a: string
    }
  const open = async (key: string) => {
    const s = await w.call(key, 'POST', '/v1/brains/dc/sessions', { purpose: 'work' })
    assert.equal(s.status, 201, s.text)
    return (s.body.session as { id: string }).id
  }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'dc', purpose: 'Declarations.' })
    await w.member('dc', con.id, 'contributor')
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'dc'"))?.id)
    for (const n of ['a', 'b', 'c', 'd'])
      ids[n] = (await save(cur.key, { type: 'fact', title: `Fact ${n}`, content: `The fact ${n}.` })).entryId
    ids.step = (
      await save(cur.key, { type: 'step', title: 'Deployed', content: 'Deployed the worker.' })
    ).entryId
  })
  after(async () => w.close())

  // In a brain of their own: the others count on what the start context of this one shows.
  describe('two at once, each saving what it had saved and declaring that of the other: both are saved', () => {
    const both = async (type: string, first: string[], then: string[]) => {
      const post = (key: string, body: Record<string, unknown>) =>
        w.call(key, 'POST', '/v1/brains/jobs/entries', { type, ...body })
      const got = new Set<string>()
      for (let i = 0; i < 25; i++) {
        const said = ['One', 'Another'].map((x) => ({
          title: `${x} ${type} ${i}`,
          content: `${x} thing ${i}.`,
        }))
        const made: string[] = []
        for (const [n, key] of first.entries()) {
          const r = await post(key, said[n] ?? {})
          assert.equal(r.status, 201, r.text)
          made.push((r.body.receipt as { entryId: string }).entryId)
        }
        for (const id of made)
          for (const key of first) assert.equal((await w.call(key, 'GET', `/v1/entries/${id}`)).status, 200)
        // Each is almost the same as the one it was, and locks it, and declares that of the other, which it locks too.
        const saves = then.map((key, n) => post(key, { ...said[n], used: [made[1 - n]] }))
        for (const r of await Promise.all(saves)) got.add(r.status < 300 ? 'saved' : `${r.status} ${r.text}`)
      }
      assert.deepEqual([...got], ['saved'])
    }
    let factory: { id: string; key: string }
    const key = async (ref: string) => {
      const r = await w.call(factory.key, 'POST', '/v1/keys/short', {
        writeBrain: 'jobs',
        ref,
        ttlMinutes: 60,
      })
      return (r.body.key as { secret: string }).secret
    }
    before(async () => {
      factory = await w.service('Jobs')
      await w.call(cur.key, 'POST', '/v1/brains', { slug: 'jobs', purpose: 'Jobs.' })
      for (const { id } of [con, factory]) await w.member('jobs', id, 'contributor')
    })

    it('the steps of two people', () => both('step', [cur.key, con.key], [cur.key, con.key]))

    it('the steps of one job, by two of its keys', async () => {
      const keys = [await key('run-1'), await key('run-1')]
      await both('step', keys, keys)
    })

    it('the notes of two jobs, each saving that of the other again', async () => {
      const [a, b] = [await key('run-2'), await key('run-3')]
      await both('note', [a, b], [b, a])
    })
  })

  it('CA-C12: an id not shown in the session is rejected; the entry is saved; the rest counts', async () => {
    const sid = await open(con.key)
    assert.equal((await w.call(con.key, 'GET', `/v1/entries/${ids.a}`)).status, 200)
    const r = await save(con.key, {
      type: 'learning',
      title: 'What I did',
      content: 'Did it.',
      sessionId: sid,
      used: [ids.a, ids.b],
    })
    assert.deepEqual(r.used, [
      { id: ids.a, status: 'counted' },
      { id: ids.b, status: 'rejected', reason: 'not shown in this session' },
    ])
    assert.equal((await counts(ids.a as string)).f, '1.50')
    assert.equal((await counts(ids.b as string)).f, '1.00')
    const e = await w.call(con.key, 'GET', `/v1/entries/${r.entryId}`)
    // Round 1 (E4): only what was accepted is kept; the rejected id is not stored.
    assert.deepEqual((e.body.entry as { usedDeclared: string[] }).usedDeclared, [ids.a])
  })

  it('CA-C13: what the session wrote gives it no evidence, even once shown', async () => {
    const sid = await open(con.key)
    const mine = await save(con.key, {
      type: 'learning',
      title: 'Mine',
      content: 'Written here.',
      sessionId: sid,
    })
    await w.call(con.key, 'GET', `/v1/entries/${mine.entryId}`)
    const r = await save(con.key, {
      type: 'note',
      title: 'Then',
      content: 'Used my own.',
      sessionId: sid,
      used: [mine.entryId],
    })
    assert.deepEqual(r.used, [{ id: mine.entryId, status: 'no_evidence', reason: 'written in this session' }])
    assert.equal((await counts(mine.entryId)).f, '1.00')
  })

  it('CA-C27: the start hook’s context with a token, before the session, by the same person: accepted', async () => {
    const hook = await w.token(cur.id)
    assert.equal((await w.call(hook, 'GET', '/v1/brains/dc/context?max=128000')).status, 200)
    w.advance(2 * 3_600_000)
    const app = await w.app(cur.id, [brainId])
    const sid = await open(app)
    const r = await save(app, {
      type: 'learning',
      title: 'Hooked',
      content: 'Used what the hook showed.',
      sessionId: sid,
      used: [ids.c],
    })
    assert.deepEqual(r.used, [{ id: ids.c, status: 'counted' }])
  })

  it('CA-C27: what was shown only to another account is rejected, as an id of another brain or none at all', async () => {
    w.advance(DAY)
    await w.call(cur.key, 'GET', `/v1/entries/${ids.d}`)
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'dc2', purpose: 'Other.' })
    const other = await w.call(cur.key, 'POST', '/v1/brains/dc2/entries', {
      type: 'fact',
      title: 'Elsewhere',
      content: 'Other brain.',
    })
    const elsewhere = (other.body.receipt as { entryId: string }).entryId
    await w.call(cur.key, 'GET', `/v1/entries/${elsewhere}`)
    const sid = await open(con.key)
    const r = await save(con.key, {
      type: 'learning',
      title: 'Claims',
      content: 'Claims to have used.',
      sessionId: sid,
      used: [ids.d, elsewhere, 'ent_nothere'],
    })
    assert.deepEqual(
      r.used?.map((u) => [u.status, u.reason]),
      [
        ['rejected', 'not shown in this session'],
        ['rejected', 'not shown in this session'],
        ['rejected', 'not shown in this session'],
      ],
    )
  })

  it('CA-B7: a step of 6 days, declared used, lapses 7 days from that moment', async () => {
    const before = await w.call(con.key, 'GET', `/v1/entries/${ids.step}`)
    const created = Date.parse((before.body.entry as { createdAt: string }).createdAt)
    w.now = new Date(created + 6 * DAY)
    const sid = await open(con.key)
    const shown = await w.call(con.key, 'GET', `/v1/entries/${ids.step}?session=${sid}`)
    assert.equal(Date.parse((shown.body.entry as { lapsesAt: string }).lapsesAt), created + 7 * DAY)
    await save(con.key, {
      type: 'note',
      title: 'Used the step',
      content: 'It helped.',
      sessionId: sid,
      used: [ids.step],
    })
    const after = await w.call(cur.key, 'GET', `/v1/entries/${ids.step}`)
    assert.equal(
      Date.parse((after.body.entry as { lapsesAt: string }).lapsesAt),
      w.clock().getTime() + 7 * DAY,
    )
  })

  it('a compiler step declares: accepted, no evidence, no renewal', async () => {
    const svc = await w.service('Fab')
    await w.member('dc', svc.id, 'contributor')
    const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
      writeBrain: 'dc',
      ref: 'compile',
      ttlMinutes: 60,
      run: 'r9',
      work: 'compile',
    })
    const key = k.body.key as { id: string; secret: string }
    const s = await w.call(svc.key, 'POST', '/v1/brains/dc/sessions', { forKey: key.id })
    const sid = (s.body.session as { id: string }).id
    await w.call(key.secret, 'GET', `/v1/entries/${ids.b}`)
    const lapse = await w.db.one<{ l: Date }>('SELECT lapse_from AS l FROM entries WHERE id = $1', [ids.b])
    w.advance(60_000)
    const r = await save(key.secret, {
      type: 'step',
      title: 'Compiled',
      content: 'Compiled the wiki.',
      sessionId: sid,
      used: [ids.b],
    })
    assert.deepEqual(r.used, [{ id: ids.b, status: 'no_evidence', reason: 'maintenance session' }])
    assert.equal((await counts(ids.b as string)).f, '1.00')
    const after = await w.db.one<{ l: Date }>('SELECT lapse_from AS l FROM entries WHERE id = $1', [ids.b])
    assert.equal(after?.l.getTime(), lapse?.l.getTime())
  })

  it('usedDeclared: [] for «I used nothing», null when nothing was declared; only the curators and the declarer see it', async () => {
    const sid = await open(con.key)
    const none = await save(con.key, {
      type: 'note',
      title: 'Nothing used',
      content: 'Nothing.',
      sessionId: sid,
      used: [],
    })
    const silent = await save(con.key, {
      type: 'note',
      title: 'Silent',
      content: 'No declaration.',
      sessionId: sid,
    })
    const get = async (key: string, id: string) =>
      (await w.call(key, 'GET', `/v1/entries/${id}`)).body.entry as Record<string, unknown>
    assert.deepEqual((await get(con.key, none.entryId)).usedDeclared, [])
    // Nothing declared: the curators read null; anyone else sees no field (round 1, E4).
    assert.ok(!('usedDeclared' in (await get(con.key, silent.entryId))))
    assert.equal((await get(cur.key, silent.entryId)).usedDeclared, null)
    assert.deepEqual((await get(cur.key, none.entryId)).usedDeclared, [])
    const reader = await w.person('Rita')
    await w.member('dc', reader.id, 'reader')
    assert.ok(!('usedDeclared' in (await get(reader.key, none.entryId))))
    const list = await w.call(reader.key, 'GET', `/v1/brains/dc/entries?session=${sid}`)
    assert.ok((list.body.items as Array<Record<string, unknown>>).every((e) => !('usedDeclared' in e)))
    const mine = await w.call(con.key, 'GET', `/v1/brains/dc/entries?session=${sid}`)
    assert.ok((mine.body.items as Array<Record<string, unknown>>).some((e) => Array.isArray(e.usedDeclared)))
  })

  it('round 1 (E4): a declaration belongs to whoever declared it — the curators and the declarer see it, the author does not', async () => {
    const ann = await w.person('Ann')
    const bob = await w.person('Bob')
    await w.member('dc', ann.id, 'contributor')
    await w.member('dc', bob.id, 'contributor')
    const leak = `ghp_${'a1B2'.repeat(9)}`
    const orig = await save(ann.key, { type: 'fact', title: 'Shared fact', content: 'Said by Ann.' })
    await w.call(bob.key, 'GET', `/v1/entries/${ids.a}`)
    // Bob says the same thing (absorbed into Ann's entry) and declares what he used, with a pasted secret among the ids.
    const r = await save(bob.key, {
      type: 'fact',
      title: 'shared fact',
      content: 'said by ann',
      used: [ids.a, leak],
    })
    assert.equal(r.entryId, orig.entryId)
    const view = async (key: string) =>
      (await w.call(key, 'GET', `/v1/entries/${orig.entryId}`)).body.entry as Record<string, unknown>
    assert.deepEqual((await view(bob.key)).usedDeclared, [ids.a])
    assert.ok(!('usedDeclared' in (await view(ann.key))), 'the author did not declare it')
    assert.deepEqual((await view(cur.key)).usedDeclared, [ids.a])
    const stored = await w.db.query<{ used: string[] }>(
      'SELECT used FROM entry_declarations WHERE entry_id = $1',
      [orig.entryId],
    )
    assert.ok(stored.every((x) => !x.used.some((u) => u.includes(leak))))
  })

  it('round 1 (E7): two saves at once, each revising its topic and declaring the other’s entry: no deadlock', async () => {
    const ann = await w.person('Ann2')
    const bob = await w.person('Bob2')
    await w.member('dc', ann.id, 'contributor')
    await w.member('dc', bob.id, 'contributor')
    const x = await save(ann.key, { type: 'fact', title: 'X', content: 'The x.', topic: 'mutual/x' })
    const y = await save(bob.key, { type: 'fact', title: 'Y', content: 'The y.', topic: 'mutual/y' })
    await w.call(ann.key, 'GET', `/v1/entries/${y.entryId}`)
    await w.call(bob.key, 'GET', `/v1/entries/${x.entryId}`)
    for (let i = 0; i < 15; i++) {
      const [a, b] = await Promise.all([
        w.call(ann.key, 'POST', '/v1/brains/dc/entries', {
          type: 'fact',
          title: 'X',
          content: `The x, ${i}.`,
          topic: 'mutual/x',
          used: [y.entryId],
        }),
        w.call(bob.key, 'POST', '/v1/brains/dc/entries', {
          type: 'fact',
          title: 'Y',
          content: `The y, ${i}.`,
          topic: 'mutual/y',
          used: [x.entryId],
        }),
      ])
      assert.equal(a.status, 201, a.text)
      assert.equal(b.status, 201, b.text)
    }
  })

  it('a step that says what it used does not wait for the same step of another run', async () => {
    const step = { type: 'step', title: 'Built it', content: 'All green.' }
    const other = await save(cur.key, step)
    await w.db.query("UPDATE entries SET stamped_ref = 'run-1' WHERE id = $1", [other.entryId])
    await w.call(con.key, 'GET', `/v1/entries/${ids.b}`)
    let go = () => {}
    const until = new Promise<void>((r) => {
      go = r
    })
    let held = () => {}
    const locked = new Promise<void>((r) => {
      held = r
    })
    const holding = w.db.tx(async (db) => {
      await db.query('SELECT 1 FROM entries WHERE id = $1 FOR UPDATE', [other.entryId])
      held()
      await until
    })
    await locked
    const saved = save(con.key, { ...step, used: [ids.b] })
    const first = await Promise.race([
      saved.then(() => 'saved'),
      new Promise((r) => setTimeout(() => r('waits'), 3000)),
    ])
    go()
    await holding
    assert.equal(first, 'saved')
    assert.notEqual((await saved).entryId, other.entryId)
  })

  it('CA-C15: a retry with the same request key answers the same and adds no evidence; more than 100 ids: 400', async () => {
    const sid = await open(con.key)
    await w.call(con.key, 'GET', `/v1/entries/${ids.c}`)
    const body = {
      type: 'note',
      title: 'Retried',
      content: 'Once.',
      sessionId: sid,
      used: [ids.c],
      requestKey: 'rk-1',
    }
    const one = await w.call(con.key, 'POST', '/v1/brains/dc/entries', body)
    const lines = (
      await w.db.one<{ n: number }>('SELECT count(*)::int AS n FROM evidence WHERE item_id = $1', [ids.c])
    )?.n
    const two = await w.call(con.key, 'POST', '/v1/brains/dc/entries', body)
    assert.deepEqual(two.body, one.body)
    assert.equal(
      (await w.db.one<{ n: number }>('SELECT count(*)::int AS n FROM evidence WHERE item_id = $1', [ids.c]))
        ?.n,
      lines,
    )
    const many = await w.call(con.key, 'POST', '/v1/brains/dc/entries', {
      type: 'note',
      title: 'Too many',
      content: 'x',
      used: Array.from({ length: 101 }, (_, i) => `ent_${i}`),
    })
    assert.equal(many.status, 400)
  })
})

// H1 (analyze, plan §11.X): what counts for «unused» and the rate is what was shown in retrievals attributed to the
// session, plus the contexts the same account asked with no session, from a key of ordinary work, in the 24 hours
// before it opened. Two runs of one service at once, and a compiler step, never count what the other saw.
describe('counted: what a session is counted as shown (H1)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let svc: { id: string; key: string }
  const ids: Record<string, string> = {}

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'h1', purpose: 'H1.' })
    await w.member('h1', svc.id, 'contributor')
    for (const n of ['a', 'b', 'c', 'd']) {
      const r = await w.call(cur.key, 'POST', '/v1/brains/h1/entries', {
        type: 'fact',
        title: `H ${n}`,
        content: `Fact ${n}.`,
      })
      ids[n] = (r.body.receipt as { entryId: string }).entryId
    }
  })
  after(async () => w.close())

  const step = async (run: string, work: string) => {
    const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
      writeBrain: 'h1',
      ref: run,
      ttlMinutes: 60,
      run,
      work,
    })
    const key = k.body.key as { id: string; secret: string }
    const s = await w.call(svc.key, 'POST', '/v1/brains/h1/sessions', { forKey: key.id })
    return { secret: key.secret, id: (s.body.session as { id: string }).id }
  }

  it('two runs at once and a compiler step: each session counts only its own', async () => {
    const r1 = await step('r1', 'task')
    const r2 = await step('r2', 'task')
    // The compiler's key opens no session: its context is one «with no session» of the service account.
    const ck = await w.call(svc.key, 'POST', '/v1/keys/short', {
      writeBrain: 'h1',
      ref: 'r3',
      ttlMinutes: 60,
      run: 'r3',
      work: 'compile',
    })
    const comp = { secret: (ck.body.key as { secret: string }).secret }
    await w.call(r1.secret, 'GET', `/v1/entries/${ids.a}`)
    await w.call(r2.secret, 'GET', `/v1/entries/${ids.b}`)
    // The main key asks a context for each step, naming its session (as Factory does), and one with none.
    await w.call(svc.key, 'GET', `/v1/brains/h1/context?max=128000&session=${r1.id}`)
    await w.call(comp.secret, 'GET', '/v1/brains/h1/context?max=128000')
    const names = async (sid: string) =>
      (await counted(w.db, sid)).map((x) => Object.entries(ids).find(([, v]) => v === x.id)?.[0]).sort()
    assert.deepEqual(await names(r1.id), ['a', 'b', 'c', 'd'], 'its read and the context named for it')
    assert.deepEqual(await names(r2.id), ['b'], 'not what r1 saw, nor its context')
    const viaA = (await counted(w.db, r1.id)).find((x) => x.id === ids.a)?.via
    assert.equal(viaA, 'direct', 'the way of the first time it was shown')
    // A step opened after the compiler's context (no session, a key of «compile» work): it does not count it.
    w.advance(60_000)
    const r4 = await step('r4', 'task')
    assert.deepEqual(await names(r4.id), [])
  })

  it('a context with no session, by a token of the same person, in the 24 hours before: counted; older or another account: not', async () => {
    const hook = await w.token(cur.id)
    await w.call(hook, 'GET', '/v1/brains/h1/context?max=128000')
    w.advance(3_600_000)
    const s = await w.call(cur.key, 'POST', '/v1/brains/h1/sessions', { purpose: 'work' })
    const sid = (s.body.session as { id: string }).id
    assert.equal((await counted(w.db, sid)).length, 4)
    w.advance(25 * 3_600_000)
    await w.call(cur.key, 'POST', `/v1/sessions/${sid}/end`)
    const s2 = await w.call(cur.key, 'POST', '/v1/brains/h1/sessions', { purpose: 'later' })
    assert.deepEqual(await counted(w.db, (s2.body.session as { id: string }).id), [])
  })
})
