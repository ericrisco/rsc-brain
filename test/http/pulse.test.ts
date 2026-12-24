// What the Activity page draws (spec activity-live): who did what, and where, counted by quarters of an hour as the
// database has it (C1); and nothing of what others searched or read, to someone who is not a curator (C2, pack rule 7).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Pulse } from '../../src/domain/pulse.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Kind = 'reads' | 'searches' | 'writes' | 'wiki'

describe('the pulse of a brain', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let brain: string
  const at = (time: string) => `2026-10-29T${time}Z`
  const get = async (key: string, q = '') => {
    const r = await w.call(key, 'GET', `/v1/brains/pulse/pulse${q}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Pulse
  }
  const total = (p: Pulse, kind?: Kind) =>
    p.cells.reduce((n, c) => (kind === undefined || c[3] === kind ? n + c[4] : n), 0)
  // «Eric (codex) > area: kind n», without the quarters: the ribbons.
  const flows = (p: Pulse) => {
    const out = new Map<string, number>()
    for (const [, who, where, kind, n] of p.cells) {
      const a = p.who[who]
      const b = p.where[where]
      const k = `${a?.name} (${a?.client}) > ${b?.kind === 'area' ? b.area : b?.kind}: ${kind}`
      out.set(k, (out.get(k) ?? 0) + n)
    }
    return Object.fromEntries([...out].sort())
  }
  // A look as the server keeps it: its line in the trail and its event, with the program that made it (domain/trail.ts).
  const look = async (o: {
    who: string
    at: string
    kind?: string
    ids?: string[]
    credential?: string
    in?: string
  }) => {
    const search = o.kind === 'search'
    const ids = o.ids ?? []
    const args = [o.in ?? brain, o.at, o.who, o.credential ?? null, o.kind ?? 'read']
    const credential = 'coalesce($4, (SELECT id FROM credentials WHERE account_id = $3 ORDER BY id LIMIT 1))'
    await w.db.query(
      `INSERT INTO trail (brain_id, at, account_id, credential_id, kind, query, result_ids)
       VALUES ($1, $2, $3, ${credential}, $5, $6, $7)`,
      [...args, search ? 'secret-words' : null, ids],
    )
    if (o.kind === 'context') return
    await w.db.query(
      `INSERT INTO events (brain_id, at, account_id, credential_id, kind, query, target_id, label, client)
       SELECT $1, $2, $3, c.id, $5, $6, $7, coalesce($8, (SELECT address FROM pages WHERE id = $7)), coalesce(c.agent, c.name)
         FROM credentials c WHERE c.id = ${credential}`,
      [
        ...args,
        search ? 'secret-words' : null,
        search ? null : (ids[0] ?? null),
        !search && ids.length > 1 ? `${ids.length} pages` : null,
      ],
    )
  }
  const key = async (
    id: string,
    account: string,
    o: { agent?: string; last?: string; name?: string } = {},
  ) => {
    await w.db.query(
      `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, agent, last_client, created_at, expires_at)
       VALUES ($1, $2, 'token', $3, $1, 'abcd', 'write', $4, $5, now(), now() + interval '9 years')`,
      [id, account, o.name ?? 'a token', o.agent ?? null, o.last ?? null],
    )
    return id
  }
  before(async () => {
    w = await world()
    w.now = new Date(at('10:07:00'))
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'pulse' })
    await w.member('pulse', ana.id, 'contributor')
    brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'pulse'"))?.id)
    await w.db.query('DELETE FROM events')
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at) VALUES
         ('p1', $1, 'law', 'source', 'The law', 'current', now(), now()),
         ('p2', $1, 'law/one', 'topic', 'One', 'stale', now(), now()),
         ('p3', $1, 'people/ana', 'topic', 'Ana', 'current', now(), now())`,
      [brain],
    )
    await key('codex1', eric.id, { agent: 'codex' })
    await key('codex2', eric.id, { agent: 'codex', name: 'another token' })
    await key('claude', ana.id, { agent: 'claude-code' })
    await look({ who: eric.id, credential: 'codex1', at: at('09:30:00'), ids: ['p1'] })
    await look({ who: eric.id, credential: 'codex2', at: at('09:44:59'), ids: ['p2'] })
    await look({ who: eric.id, credential: 'codex1', at: at('09:45:00'), ids: ['p3'] })
    await look({ who: eric.id, credential: 'codex1', at: at('10:04:00'), kind: 'search', ids: ['p1', 'p2'] })
    // A copy of the wiki by a program, an entry of the journal, a page that is gone, and a context (no kind of ours).
    await look({ who: eric.id, credential: 'codex1', at: at('08:00:00'), ids: ['p1', 'p2', 'p3'] })
    await look({ who: eric.id, credential: 'codex1', at: at('08:01:00'), ids: ['ent_1'] })
    await look({ who: eric.id, credential: 'codex1', at: at('08:02:00'), ids: ['pg_gone'] })
    await look({ who: eric.id, credential: 'codex1', at: at('08:03:00'), kind: 'context' })
    await look({ who: ana.id, credential: 'claude', at: at('07:00:00'), ids: ['p2'] })
    // Outside: the first instant of the 24 hours is in, the one before it is not.
    await look({ who: ana.id, credential: 'claude', at: '2026-10-28T10:15:00Z', kind: 'search' })
    await look({ who: ana.id, credential: 'claude', at: '2026-10-28T10:14:59Z', kind: 'search' })
    await w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, credential_id, target_id, label, client) VALUES
         ($1, $2, 'entry.saved', $4, 'claude', 'ent_1', 'x', 'claude-code'),
         ($1, $3, 'entry.revised', $5, 'codex1', 'ent_1', 'x', 'codex'),
         ($1, $3, 'session.opened', $5, 'codex1', 'ses_1', 'x', 'codex')`,
      [brain, at('09:00:00'), at('10:05:00'), ana.id, eric.id],
    )
    await w.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, credential_id, kind, summary, pages) VALUES
         ('l1', $1, $2, $3, 'codex1', 'write', 'x', '{law,law/one}'), ('l2', $1, $2, $3, 'codex1', 'write', 'x', '{law,people/ana}'),
         ('l3', $1, $2, $3, 'codex1', 'write', 'x', '{}')`,
      [brain, at('09:10:00'), eric.id],
    )
  })
  after(async () => w?.close())

  it('goes by quarters of an hour, the running one last, and counts each thing once', async () => {
    const p = await get(eric.key)
    assert.deepEqual(
      [p.since, p.until, p.now],
      [at('10:15:00.000').replace('29', '28'), at('10:15:00.000'), at('10:07:00.000')],
    )
    assert.equal(p.own, false)
    assert.equal(total(p), 14)
    assert.deepEqual(
      (['reads', 'searches', 'writes', 'wiki'] as const).map((k) => total(p, k)),
      [7, 2, 2, 3],
    )
    const db = await w.db.one<{ n: number }>(
      `SELECT ((SELECT count(*) FROM trail WHERE brain_id = $1 AND kind <> 'context' AND at >= $2 AND at < $3)
             + (SELECT count(*) FROM events WHERE brain_id = $1 AND kind LIKE 'entry.%' AND at >= $2 AND at < $3)
             + (SELECT count(*) FROM wiki_log WHERE brain_id = $1 AND at >= $2 AND at < $3))::int AS n`,
      [brain, p.since, p.until],
    )
    assert.equal(total(p), db?.n)
    // 09:30 to 09:45 is the quarter 93: 09:44:59 is in it, 09:45:00 is not.
    const quarter = (i: number) => p.cells.filter((c) => c[0] === i).reduce((n, c) => n + c[4], 0)
    assert.deepEqual([quarter(0), quarter(93), quarter(94), quarter(95)], [1, 2, 1, 2])
  })

  it('says who did it, by person and program, and where: an area, the journal, several at once, or gone', async () => {
    const p = await get(eric.key)
    assert.deepEqual(flows(p), {
      'Ana (claude-code) > journal: writes': 1,
      'Ana (claude-code) > law: reads': 1,
      'Ana (claude-code) > several: searches': 1,
      'Eric (codex) > gone: reads': 1,
      'Eric (codex) > journal: reads': 1,
      'Eric (codex) > journal: writes': 1,
      'Eric (codex) > law: reads': 2,
      'Eric (codex) > law: wiki': 1,
      'Eric (codex) > people: reads': 1,
      'Eric (codex) > several: reads': 1,
      'Eric (codex) > several: searches': 1,
      'Eric (codex) > several: wiki': 2,
    })
    assert.equal(p.where.find((a) => a.area === 'law')?.title, 'The law')
    assert.equal(p.where.find((a) => a.area === 'people')?.title, null)
    // The pages of a copy, beside the one time it was made.
    assert.deepEqual(
      p.cells.filter((c) => c[3] === 'reads' && p.where[c[2]]?.kind === 'several').map((c) => [c[4], c[5]]),
      [[1, 3]],
    )
    assert.deepEqual(p.recent, { minutes: 5, reads: 0, searches: 1, writes: 1, wiki: 0 })
    assert.equal(p.lastAt, at('10:05:00.000'))
    assert.equal(p.who.find((a) => a.name === 'Ana')?.lastAt, at('09:00:00.000'))
  })

  it('takes the stretch asked for, in whole quarters, up to the 25 hours of the day the clocks go back', async () => {
    const p = await get(eric.key, `?since=${at('09:31:00')}&until=${at('09:44:00')}`)
    assert.deepEqual([p.since, p.until, total(p)], [at('09:30:00.000'), at('09:45:00.000'), 2])
    // 25 October in Madrid: 25 hours, and 02:30 happens twice, each in its own quarter.
    await look({ who: eric.id, credential: 'codex1', at: '2026-10-25T00:30:00Z', ids: ['p1'] })
    await look({ who: eric.id, credential: 'codex1', at: '2026-10-25T01:30:00Z', ids: ['p1'] })
    const day = await get(eric.key, '?since=2026-10-24T22:00:00Z&until=2026-10-25T23:00:00Z')
    assert.deepEqual(
      day.cells.map((c) => c[0]),
      [10, 14],
    )
    await w.db.query("DELETE FROM events WHERE at < '2026-10-26'")
  })

  it('C2: a contributor gets nothing of what others searched or read: no number, no name, no area, no last time', async () => {
    const p = await get(ana.key)
    assert.equal(p.own, true)
    assert.deepEqual(flows(p), {
      'Ana (claude-code) > journal: writes': 1,
      'Ana (claude-code) > law: reads': 1,
      'Ana (claude-code) > several: searches': 1,
      // What anyone in the brain may see: the writes and the changes to the wiki.
      'Eric (codex) > journal: writes': 1,
      'Eric (codex) > law: wiki': 1,
      'Eric (codex) > several: wiki': 2,
    })
    assert.deepEqual(p.recent, { minutes: 5, reads: 0, searches: 0, writes: 1, wiki: 0 })
    assert.equal(
      p.where.some((a) => a.area === 'people' || a.kind === 'gone'),
      false,
    )
    // Someone who only looked is not there at all, and what they do changes no letter of the answer.
    const cleo = await w.person('Cleo')
    await w.member('pulse', cleo.id, 'curator')
    const was = JSON.stringify(await get(ana.key))
    await key('cleokey', cleo.id, { agent: 'cursor' })
    await look({ who: cleo.id, credential: 'cleokey', at: at('10:06:30'), ids: ['p3'] })
    await look({ who: cleo.id, credential: 'cleokey', at: at('10:06:40'), kind: 'search', ids: ['p3'] })
    await look({ who: eric.id, credential: 'codex1', at: at('10:06:50'), ids: ['p1', 'p3'] })
    assert.equal(JSON.stringify(await get(ana.key)), was)
    assert.ok((await get(eric.key)).who.some((a) => a.name === 'Cleo'))
    await w.db.query("DELETE FROM events WHERE at >= '2026-10-29T10:06:00Z'")
  })

  it("C2: a reader too; and an agent's short key gets only what it did itself, not what its service did", async () => {
    const rita = await w.person('Rita')
    await w.member('pulse', rita.id, 'reader')
    assert.deepEqual(
      Object.keys(flows(await get(rita.key))).filter((k) => /reads|searches/.test(k)),
      [],
    )
    const factory = await w.service('Factory')
    await w.member('pulse', factory.id, 'contributor')
    const made = async (agent: string) => {
      const r = await w.call(factory.key, 'POST', '/v1/keys/short', {
        writeBrain: 'pulse',
        agent,
        ref: `run ${agent}`,
        ttlMinutes: 60,
      })
      assert.equal(r.status, 201, r.text)
      return r.body.key as { id: string; secret: string }
    }
    const one = await made('one')
    const two = await made('two')
    await look({ who: factory.id, credential: one.id, at: at('10:01:00'), ids: ['p1'] })
    await look({ who: factory.id, credential: two.id, at: at('10:01:00'), ids: ['p3'] })
    const looks = (p: Pulse) => Object.entries(flows(p)).filter(([k]) => /reads|searches/.test(k))
    assert.deepEqual(looks(await get(one.secret)), [['Factory (one) > law: reads', 1]])
    assert.deepEqual(looks(await get(two.secret)), [['Factory (two) > people: reads', 1]])
    assert.equal(looks(await get(factory.key)).length, 2, 'a service sees what its own keys did')
    await w.db.query('DELETE FROM events WHERE account_id = $1', [factory.id])
  })

  // Through the door, as a person does it: what is asked with a key changes what the key says of its program.
  it('C2: using a key later, with another program, tells a contributor nothing and rewrites nothing', async () => {
    const boss = await w.person('Boss')
    await w.call(boss.key, 'POST', '/v1/brains', { slug: 'door' })
    const mate = await w.person('Mate')
    await w.member('door', mate.id, 'contributor')
    const ask = async (program: string, method: string, path: string, body?: unknown) => {
      const r = await fetch(`${w.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${boss.key}`,
          'user-agent': program,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const text = await r.text()
      assert.ok(r.ok, `${path}: ${text}`)
      return JSON.parse(text)
    }
    const seen = async (who: string) =>
      (await w.call(who, 'GET', '/v1/brains/door/pulse')).body as unknown as Pulse
    const before = w.now
    const key = String((await w.db.one('SELECT id FROM credentials WHERE account_id = $1', [boss.id]))?.id)
    const granted = await w.callWeb(await w.web(boss.id), 'PUT', `/v1/brains/door/wiki/writers/${key}`)
    assert.equal(granted.status, 200, granted.text)
    const saved = await ask('writer/1.0', 'POST', '/v1/brains/door/entries', {
      type: 'fact',
      title: 'One',
      content: 'Something said.',
    })
    await ask('writer/1.0', 'POST', '/v1/brains/door/wiki/write', {
      title: 'A first page',
      reason: 'A page to have.',
      ops: [
        {
          op: 'create',
          address: 'plans',
          type: 'topic',
          title: 'Plans',
          summary: 'A page.',
          body: 'About plans.',
          sources: [{ entryId: saved.receipt.entryId }],
          reason: 'From the journal.',
        },
      ],
    })
    const was = JSON.stringify(await seen(mate.key))
    assert.match(was, /writer/)
    // Past the minute in which a key keeps its last program (auth/principal.ts).
    w.advance(120_000)
    await ask('snooper/9.9', 'GET', '/v1/search?q=said&brains=door')
    await ask('snooper/9.9', 'GET', '/v1/brains/door/pages/plans')
    assert.match(
      String((await w.db.one('SELECT last_client FROM credentials WHERE id = $1', [key]))?.last_client),
      /snooper/,
    )
    w.now = before
    const now = await seen(mate.key)
    assert.equal(JSON.stringify(now), was)
    // To a curator: each thing with the program that did it, as the list says.
    w.advance(120_000)
    const f = flows(await seen(boss.key))
    assert.deepEqual(Object.keys(f), [
      'Boss (snooper/9.9) > plans: reads',
      'Boss (snooper/9.9) > several: searches',
      'Boss (writer/1.0) > journal: writes',
      'Boss (writer/1.0) > plans: wiki',
    ])
    // A change whose event cannot be told says the key, not a program: to a curator, and to whose it is. Someone else is
    // not told the name its owner gave it.
    await w.db.query("UPDATE events SET label = 'other' WHERE kind = 'wiki.changed'")
    assert.ok('Boss (test) > plans: wiki' in flows(await seen(boss.key)))
    const theirs = flows(await seen(mate.key))
    assert.ok('Boss (unknown program) > plans: wiki' in theirs, JSON.stringify(theirs))
    // Nor when it was kept with what was done, as the name of a program nobody said.
    await w.db.query(
      `UPDATE events SET client = 'test'
        WHERE kind LIKE 'entry.%' AND brain_id = (SELECT id FROM brains WHERE slug = 'door')`,
    )
    assert.doesNotMatch(JSON.stringify(await seen(mate.key)), /"client":"test"/)
    assert.ok('Boss (test) > journal: writes' in flows(await seen(boss.key)))
    // Whoever curates is told it, of anybody's key.
    const mateIs = (role: string) =>
      w.db.query('UPDATE memberships SET role = $2 WHERE account_id = $1', [mate.id, role])
    await mateIs('curator')
    assert.ok('Boss (test) > journal: writes' in flows(await seen(mate.key)))
    await mateIs('contributor')
    await w.db.query("UPDATE memberships SET role = 'reader' WHERE account_id = $1", [boss.id])
    assert.ok('Boss (test) > journal: writes' in flows(await seen(boss.key)), 'one’s own')
    // The agent of a key, or the app of a connection, is what works with it, not a name for oneself.
    await w.db.query("UPDATE credentials SET agent = 'claude' WHERE id = $1", [key])
    assert.ok('Boss (claude) > plans: wiki' in flows(await seen(mate.key)))
    w.now = before
  })

  it('an area out of the busiest is there when asked for, and all of them can be looked for', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'laws' })
    const laws = String((await w.db.one("SELECT id FROM brains WHERE slug = 'laws'"))?.id)
    await w.member('laws', ana.id, 'contributor')
    await w.db.query('DELETE FROM events WHERE brain_id = $1', [laws])
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
       SELECT 'n' || i, $1, 'law-' || i, 'topic', CASE WHEN i = 150 THEN 'Llei de l''habitatge digne i accessió' ELSE 'L' || i END,
              'current', now(), now() FROM generate_series(1, 150) i`,
      [laws],
    )
    for (let i = 1; i <= 150; i++)
      await look({ in: laws, who: eric.id, credential: 'codex1', at: at('09:00:00'), ids: [`n${i}`] })
    const law = 'law-150'
    const p = async (q = '') =>
      (await w.call(eric.key, 'GET', `/v1/brains/laws/pulse${q}`)).body as unknown as Pulse
    // The first 40 by name when all are as busy: this one is not.
    const busiest = (await p()).where.filter((a) => a.kind === 'area').map((a) => String(a.area))
    const out = Array.from({ length: 150 }, (_, i) => `law-${i + 1}`).find(
      (a) => !busiest.includes(a),
    ) as string
    const asked = await p(`?area=${out}`)
    assert.ok(asked.where.some((a) => a.area === out))
    assert.equal(asked.where.find((a) => a.kind === 'rest')?.areas, 109)
    assert.equal(total(asked), 150)
    assert.equal((await p('?area=nowhere')).where.length, 41)
    type Areas = { total: number; items: { area: string; title: string | null; times: number }[] }
    const find = async (who: string, q = '') => {
      const r = await w.call(who, 'GET', `/v1/brains/laws/pulse/areas${q}`)
      assert.equal(r.status, 200, r.text)
      return r.body as unknown as Areas
    }
    const every = await find(eric.key)
    assert.deepEqual([every.total, every.items.length], [150, 100])
    // By its title, whatever its accents and capitals, or by its address; and only in the stretch asked for.
    assert.deepEqual(await find(eric.key, '?q=ACCESSIO'), {
      total: 1,
      items: [{ area: law, title: "Llei de l'habitatge digne i accessió", times: 1 }],
    })
    assert.equal((await find(eric.key, '?q=law-150')).total, 1)
    assert.equal((await find(eric.key, `?since=${at('06:00:00')}&until=${at('07:00:00')}`)).total, 0)
    // Pack rule 7: where others read is not told, not even as «nothing found».
    assert.deepEqual(await find(ana.key), { total: 0, items: [] })
    assert.deepEqual((await w.call(ana.key, 'GET', `/v1/brains/laws/pulse?area=${law}`)).body.where, [])
  })

  it('names go out clean: a secret pasted as a name is not said, two people of one name stay two', async () => {
    const other = await w.person('Eric')
    await w.member('pulse', other.id, 'contributor')
    const secret = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`
    await key('leaky', other.id, { agent: secret })
    await look({ who: other.id, credential: 'leaky', at: at('06:00:00'), ids: ['p1'] })
    const p = await get(eric.key)
    assert.ok(!JSON.stringify(p).includes(secret))
    assert.equal(p.who.filter((a) => a.name === 'Eric').length, 2)
    assert.equal(new Set(p.who.map((a) => a.id)).size, 3)
    await w.db.query("DELETE FROM events WHERE credential_id = 'leaky'")
  })

  it('keeps the busiest areas and people, and adds up the rest', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'wide' })
    const wide = String((await w.db.one("SELECT id FROM brains WHERE slug = 'wide'"))?.id)
    await w.db.query('DELETE FROM events WHERE brain_id = $1', [wide])
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
       SELECT 'w' || i, $1, 'area-' || i, 'topic', 'A' || i, 'current', now(), now() FROM generate_series(1, 60) i`,
      [wide],
    )
    for (const [i, n] of [[1, 3], ...Array.from({ length: 59 }, (_, x) => [x + 2, 1])] as [number, number][])
      for (let x = 0; x < n; x++)
        await look({ in: wide, who: eric.id, credential: 'codex1', at: at('09:00:00'), ids: [`w${i}`] })
    const r = await w.call(eric.key, 'GET', '/v1/brains/wide/pulse')
    const p = r.body as unknown as Pulse
    assert.equal(p.where.filter((a) => a.kind === 'area').length, 40)
    const rest = p.where.findIndex((a) => a.kind === 'rest')
    assert.equal(p.where[rest]?.areas, 20)
    assert.equal(
      p.cells.filter((c) => c[2] === rest).reduce((n, c) => n + c[4], 0),
      20,
    )
    assert.equal(p.where[0]?.area, 'area-1')
    assert.equal(total(p), 62)
  })

  it('with nothing in the 24 hours, says when the last thing was, as the person asking may know it', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'still' })
    const still = String((await w.db.one("SELECT id FROM brains WHERE slug = 'still'"))?.id)
    await w.member('still', ana.id, 'contributor')
    await w.db.query('DELETE FROM events WHERE brain_id = $1', [still])
    const ask = async (who: string) =>
      (await w.call(who, 'GET', '/v1/brains/still/pulse')).body as unknown as Pulse
    assert.deepEqual([(await ask(eric.key)).cells, (await ask(eric.key)).lastAt], [[], null])
    await look({ in: still, who: ana.id, at: '2026-10-20T08:00:00Z' })
    await look({ in: still, who: eric.id, at: '2026-10-22T08:00:00Z' })
    assert.equal((await ask(eric.key)).lastAt, '2026-10-22T08:00:00.000Z')
    assert.equal((await ask(ana.key)).lastAt, '2026-10-20T08:00:00.000Z')
  })

  it('C2: a short key is told the last time of its own looks only, not of another key of its service', async () => {
    const factory = await w.service('Factory')
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'agents' })
    await w.member('agents', factory.id, 'contributor')
    const keys = String((await w.db.one("SELECT id FROM brains WHERE slug = 'agents'"))?.id)
    const made = async (agent: string) => {
      const r = await w.call(factory.key, 'POST', '/v1/keys/short', {
        writeBrain: 'agents',
        agent,
        ref: `last ${agent}`,
        ttlMinutes: 60,
      })
      assert.equal(r.status, 201, r.text)
      return r.body.key as { id: string; secret: string }
    }
    const a = await made('a')
    const b = await made('b')
    await w.db.query('DELETE FROM events WHERE brain_id = $1', [keys])
    await look({ in: keys, who: factory.id, credential: a.id, at: at('10:01:00') })
    const last = async (who: string) => {
      const r = await w.call(who, 'GET', '/v1/brains/agents/pulse')
      assert.equal(r.status, 200, r.text)
      return (r.body as unknown as Pulse).lastAt
    }
    assert.equal(await last(a.secret), at('10:01:00.000'))
    assert.equal(await last(b.secret), null)
  })

  it('past 100 doers, the least busy are added up in one without a name, and nobody takes what they did', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'crowd' })
    const crowd = String((await w.db.one("SELECT id FROM brains WHERE slug = 'crowd'"))?.id)
    await w.db.query('DELETE FROM events WHERE brain_id = $1', [crowd])
    // 103 programs of one person: the first three did one thing each, the others two.
    await w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, credential_id, client)
       SELECT $1, $2::timestamptz + i * interval '1 second', 'search', $3, 'codex1', 'program-' || i
         FROM generate_series(1, 103) i, generate_series(1, CASE WHEN i <= 3 THEN 1 ELSE 2 END)`,
      [crowd, at('09:00:00'), eric.id],
    )
    const p = (await w.call(eric.key, 'GET', '/v1/brains/crowd/pulse')).body as unknown as Pulse
    assert.equal(p.who.length, 101)
    assert.deepEqual(p.who[100], {
      kind: 'rest',
      id: null,
      name: null,
      client: null,
      service: false,
      lastAt: at('09:00:03.000'),
      keys: 3,
    })
    const did = p.who.map((_, i) => p.cells.filter((c) => c[1] === i).reduce((n, c) => n + c[4], 0))
    assert.deepEqual(did, [...Array(100).fill(2), 3])
    assert.equal(
      p.who.some((d) => ['program-1', 'program-2', 'program-3'].includes(String(d.client))),
      false,
    )
  })

  it('the title of a retired page is not said, in the drawing or in the list of areas', async () => {
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
       VALUES ('old', $1, 'attic', 'topic', 'Better not said', 'retired', now(), now())`,
      [brain],
    )
    await look({ who: eric.id, credential: 'codex1', at: at('05:00:00'), ids: ['old'] })
    const q = `?since=${at('05:00:00')}&until=${at('05:15:00')}`
    assert.deepEqual((await get(eric.key, q)).where, [{ kind: 'area', area: 'attic', title: null, areas: 1 }])
    assert.deepEqual((await w.call(eric.key, 'GET', `/v1/brains/pulse/pulse/areas${q}`)).body, {
      total: 1,
      items: [{ area: 'attic', title: null, times: 1 }],
    })
    await w.db.query("DELETE FROM events WHERE target_id = 'old'")
  })

  it('an entry changed, or saved again, is a write too', async () => {
    await w.db.query(
      `INSERT INTO events (brain_id, at, kind, account_id, credential_id, target_id, label, client) VALUES
         ($1, $2, 'entry.changed', $3, 'codex1', 'ent_again', 'x', 'codex'),
         ($1, $2, 'entry.repeated', $3, 'codex1', 'ent_again', 'x', 'codex')`,
      [brain, at('04:00:00'), eric.id],
    )
    assert.deepEqual(flows(await get(eric.key, `?since=${at('04:00:00')}&until=${at('04:15:00')}`)), {
      'Eric (codex) > journal: writes': 2,
    })
    await w.db.query("DELETE FROM events WHERE target_id = 'ent_again'")
  })

  // Each page is found by its key, so how many there are costs nothing here: 78,000 were measured apart (spec, C6).
  it('C6: with 23,000 looks in the day it answers in under a second, and counts them all', async () => {
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'huge' })
    const huge = String((await w.db.one("SELECT id FROM brains WHERE slug = 'huge'"))?.id)
    await w.member('huge', ana.id, 'contributor')
    await w.db.query('DELETE FROM events WHERE brain_id = $1', [huge])
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at)
       SELECT 'h' || i, $1, 'l' || (i % 600) || '/a' || i, 'topic', 'T', 'current', now(), now()
         FROM generate_series(1, 2000) i`,
      [huge],
    )
    // One in four a search; one read in fifty, a copy of 200 pages.
    await w.db.query(
      `INSERT INTO events (brain_id, at, account_id, credential_id, client, kind, target_id, label)
       SELECT $1, $2::timestamptz - (i * 3.7 || ' seconds')::interval, CASE WHEN i % 2 = 0 THEN $3 ELSE $4 END,
              CASE WHEN i % 2 = 0 THEN 'codex1' ELSE 'claude' END, 'codex', CASE WHEN i % 4 = 0 THEN 'search' ELSE 'read' END,
              CASE WHEN i % 4 > 0 THEN 'h' || (1 + (i * 7919) % 2000) END, CASE WHEN i % 50 = 1 THEN '200 pages' END
         FROM generate_series(1, 23000) i`,
      [huge, at('10:06:00'), eric.id, ana.id],
    )
    await w.db.query('ANALYZE pages, events')
    for (const [who, n] of [
      [eric.key, 23_000],
      [ana.key, 11_500],
    ] as const) {
      // The best of three: what it costs, not what the neighbours of this machine do.
      const took: number[] = []
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now()
        const r = await w.call(who, 'GET', '/v1/brains/huge/pulse')
        took.push(performance.now() - t0)
        assert.equal(total(r.body as unknown as Pulse), n)
      }
      assert.ok(Math.min(...took) < 1_000, `${took.map(Math.round).join(', ')} ms`)
    }
  })

  it('refuses a stretch it cannot draw, and a brain one is not in', async () => {
    for (const q of [
      'since=yesterday',
      'since=2026-10-29',
      `since=${at('10:00:00')}&until=${at('09:00:00')}`,
      'since=2026-10-27T10:00:00Z&until=2026-10-29T10:00:00Z',
      'since=2026-13-45T10:00:00Z',
      // Days that are not: a clock would move them on in silence.
      'since=2026-02-30T10:00:00Z',
      'until=2026-02-29T10:00:00Z',
      'since=2026-04-31T10:00:00%2B02:00',
    ])
      assert.equal((await w.call(eric.key, 'GET', `/v1/brains/pulse/pulse?${q}`)).status, 400, q)
    const out = await w.person('Out')
    assert.equal((await w.call(out.key, 'GET', '/v1/brains/pulse/pulse')).status, 404)
    assert.equal((await w.call(null, 'GET', '/v1/brains/pulse/pulse')).status, 401)
  })
})
