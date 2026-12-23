// A purge works through every revision of a page in one go, and an import brings a page with as many as its file holds
// (final security check of v0.10.0): what it does grows with them, never with their square, or one purge stops the
// server for everyone. Told by the steps it takes and not by the clock: eight times the revisions take eight times the
// steps, or a little more. A square would take sixty-four; more than thirty-two is refused, so there is room for both.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { rootProposal } from '../../src/domain/wiki/chain.ts'
import { taughtBy } from '../../src/domain/wiki/changes.ts'
import { purgePageRevisions, purgeProposal } from '../../src/domain/wiki/purge.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { steps } from '../helpers/steps.ts'
import { type World, world } from '../helpers/world.ts'

// More than the scrub reads at once (500 rows).
const N = 600
const TIMES = 8

describe('a purge grows with the page, never with its square', { skip: skipPg }, () => {
  let w: World
  let web: string
  let boss: string
  let key: string
  let brains = 0
  const start = async () => {
    w = await world()
    const bruna = await w.person('Bruna', { isAdmin: true })
    boss = bruna.id
    key = bruna.key
    web = await w.web(boss)
  }
  before(start)
  after(async () => w?.close())

  // A brain with one page of `n` revisions with a name in them, as an import may bring it: each one as `row` says, in SQL, of its number i.
  const page = async (n: number, row: { body: string; restores?: string; purged?: string }) => {
    brains += 1
    const slug = `gr${brains}`
    await w.call(key, 'POST', '/v1/brains', { slug, purpose: 'Grows.' })
    const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, {
      op: 'create',
      address: 'page/one',
      type: 'topic',
      title: 'T',
      summary: 'S.',
      body: 'Ana Secreta.',
    })
    assert.equal(r.status, 201, r.text)
    const id = String(
      (
        await w.db.one('SELECT p.id FROM pages p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1', [
          slug,
        ])
      )?.id,
    )
    await w.db.query('DELETE FROM page_revisions WHERE page_id = $1', [id])
    await w.db.query(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id,
         credential_id, created_at, restores, purged_at)
       SELECT $1, i, 'page/one', 'topic', 'T', 'S.', ${row.body}, '{}', 'current', 'import', $2, 'crd_import', now(),
              ${row.restores ?? 'NULL'}, ${row.purged ?? 'NULL'}
         FROM generate_series(1, $3::int) i`,
      [id, boss, n],
    )
    await w.db.query('UPDATE pages SET revision = $2 WHERE id = $1', [id, n])
    return slug
  }
  const purge = async (slug: string, revisions: number[], gone: number) => {
    const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/purge`, {
      address: 'page/one',
      revisions,
      text: ['Ana Secreta'],
      reason: 'Personal data.',
    })
    assert.equal(r.status, 200, r.text)
    assert.equal((r.body.revisions as number[]).length, gone)
  }
  const grows = async (what: string, run: (n: number) => Promise<() => Promise<void>>) => {
    const cost = async (n: number) => steps(await run(n))
    const [one, many] = [await cost(N), await cost(N * TIMES)]
    assert.ok(many < one * TIMES * 4, `${what}: ${N} take ${one} steps, ${N * TIMES} take ${many}`)
  }

  it('revisions that all say the same', () =>
    grows('the same', async (n) => {
      const a = await page(n, { body: `'Ana Secreta.'` })
      return () => purge(a, [1], n)
    }))

  it('each one puts back the one before, and all but the first were purged', () =>
    grows('a chain', async (n) => {
      const a = await page(n, {
        body: `CASE WHEN i = 1 THEN 'Ana Secreta.' ELSE '' END`,
        restores: 'CASE WHEN i > 1 THEN i - 1 END',
        purged: 'CASE WHEN i > 1 THEN now() END',
      })
      return () => purge(a, [1], 1)
    }))

  it('as many as a purge may name, each saying something else', () =>
    grows('named', async (n) => {
      const a = await page(n, { body: `'Ana Secreta ' || i` })
      const named = Array.from({ length: Math.min(n, 1000) }, (_, i) => i + 1)
      return () => purge(a, named, named.length)
    }))

  it('as many lines of the log and labels with a start of the name, some with nothing that says what they are of', () =>
    grows('cut names', async (n) => {
      const a = await page(n, { body: `'Ana Secreta ' || i` })
      await w.db.query(
        `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages)
         SELECT 'wlg_' || $1 || i, b.id, now(), $2, 'direct', 'Written directly by "k": ' || i || ' of Ana Secr…', '{page/one}'
           FROM brains b, generate_series(1, $3::int) i WHERE b.slug = $1`,
        [a, boss, n],
      )
      await w.db.query(
        `INSERT INTO events (at, brain_id, account_id, kind, target_id, label)
         SELECT now(), b.id, $2, 'wiki.changed', CASE WHEN i % 2 = 0 THEN p.id END, 'Written directly by "k": ' || i || ' of Ana Secr…'
           FROM generate_series(1, $3::int) i, brains b JOIN pages p ON p.brain_id = b.id WHERE b.slug = $1`,
        [a, boss, n],
      )
      return async () => {
        await purge(a, [1], 1)
        const left = await w.db.one(
          `SELECT (SELECT count(*)::int FROM events e WHERE e.brain_id = b.id AND label LIKE '%Secr%')
                + (SELECT count(*)::int FROM wiki_log l WHERE l.brain_id = b.id AND summary LIKE '%Secr%') AS n
             FROM brains b WHERE b.slug = $1`,
          [a],
        )
        assert.equal(left?.n, 0)
      }
    }))

  // What the database does is counted by the rows it reads for it, of every table, inside one transaction.
  const rowsRead = async (db: Db, work: () => Promise<unknown>) => {
    const read = async () =>
      Number(
        (await db.one('SELECT sum(seq_tup_read + idx_tup_fetch)::text AS n FROM pg_stat_xact_user_tables'))
          ?.n,
      )
    const was = await read()
    await work()
    return (await read()) - was
  }
  const back = new Error('put back')
  const readBy = async (work: (db: Db) => Promise<unknown>) => {
    let n = 0
    await w.db
      .tx(async (db) => {
        n = await rowsRead(db, () => work(db))
        throw back
      })
      .catch((err) => assert.equal(err, back))
    return n
  }

  // The scrub reads 500 rows at a time. Each time it goes on from where it was: it does not read again all that is left.
  it('the text of a large brain is read twice, to take it off and to see that none is left', async () => {
    // In a database of its own: what other tests left there is read too.
    await w.close()
    await start()
    const ctx = { who: await principalOfSession(w, web), clock: w.clock }
    for (const [what, many, sql] of [
      [
        'events',
        20_000,
        `INSERT INTO events (at, brain_id, kind, target_id, label) SELECT now(), $1, 'entry.saved', 'ent_' || i, 'Note ' || i
           FROM generate_series(1, $2::int) i`,
      ],
      [
        'trail',
        20_000,
        `INSERT INTO trail (at, brain_id, account_id, credential_id, kind, query) SELECT now(), $1, 'acc', 'crd', 'search', 'note ' || i FROM generate_series(1, $2::int) i`,
      ],
      [
        'pages and their revisions',
        8000,
        `WITH p AS (INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, revision, created_at, updated_at)
             SELECT 'pg_' || $1 || i, $1, 'other/n' || i, 'topic', 'T', '', 'B.', 'current', 1, now(), now()
               FROM generate_series(1, $2::int) i RETURNING *)
         INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id, credential_id, created_at)
           SELECT id, 1, address, type, title, summary, body, tags, status, 'import', $3, 'crd', now() FROM p`,
      ],
    ] as const) {
      const slug = await page(1, { body: `'Ana Secreta.'` })
      const brain = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
      await w.db.query(sql, sql.includes('$3') ? [brain, many, boss] : [brain, many])
      await w.db.query('ANALYZE')
      const read = await readBy((db) =>
        purgePageRevisions({ ...ctx, db }, slug, { address: 'page/one' }, [1], ['Ana Secreta'], 'Private.'),
      )
      // Each row twice, the page a revision is of, and what else a purge looks at.
      assert.ok(read < many * 20, `${what}: ${many} rows, ${read} read`)
    }
  })

  // A proposal whose change was undone, that undo undone, and so on, `n` times on one page, by the same account and at
  // the same moment, with its line of the log, its activity and its correction each; `named`: they say the proposal.
  const id = (kind: string, i: string) => `'${kind}_' || lpad(to_hex(${i}), 12, '0')`
  const chain = async (n: number, named: boolean) => {
    brains += 1
    const slug = `gr${brains}`
    await w.call(key, 'POST', '/v1/brains', { slug, purpose: 'Grows.' })
    const brain = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
    const add = (sql: string, extra: unknown[] = []) => w.db.query(sql, [brain, boss, n, ...extra])
    const s = brains * 1_000_000
    const at = (kind: string, i: string) => id(kind, `${s} + ${i}`)
    const prp = `prp_${s.toString(16).padStart(12, '0')}`
    await w.db.query(
      `INSERT INTO proposals (id, brain_id, author_id, credential_id, title, reason, status, created_at)
       VALUES ($1, $2, $3, 'crd_x', 'P', 'R.', 'approved', now())`,
      [prp, brain, boss],
    )
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, revision, created_at, updated_at)
       VALUES ($2, $1, 'page/one', 'topic', 'T', 'S.', 'B.', 'current', $3, now(), now())`,
      [brain, `pg_${s}`, n],
    )
    const from = 'FROM generate_series(1, $3::int) i WHERE $1::text <> $2::text'
    await add(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id,
         credential_id, created_at, reason, note, proposal_id)
       SELECT $4, i, 'page/one', 'topic', 'T', 'S.', 'B.', '{}', 'current', 'undo', $2, 'crd_x', now(), 'Why.',
              'undo of change ' || ${at('chg', 'i')}, $5 ${from}`,
      [`pg_${s}`, named ? prp : null],
    )
    await add(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages, proposal_id)
       SELECT ${at('wlg', 'i')}, $1, now(), $2, 'undo', 'Undone: P ' || i, '{page/one}', $4 ${from}`,
      [named ? prp : null],
    )
    await add(
      `INSERT INTO events (at, brain_id, account_id, kind, label)
       SELECT now(), $1, $2, 'wiki.changed', 'Undone: P ' || i ${from}`,
    )
    await add(
      `INSERT INTO wiki_changes (id, brain_id, log_id, proposal_id, actor_id, credential_id, created_at, state)
       SELECT ${at('chg', 'i')}, $1, ${at('wlg', 'i')}, CASE WHEN i = 1 THEN $4 END, $2, 'crd_x', now(), 'undone' ${from}`,
      [prp],
    )
    await add(
      `INSERT INTO wiki_change_parts (change_id, part, page_id, revision_before, revision_after, address_after, state,
         undo_revision)
       SELECT ${at('chg', 'i')}, 0, $4, i - 1, i, 'page/one', 'undone', CASE WHEN i < $3 THEN i + 1 END ${from}`,
      [`pg_${s}`],
    )
    return { brain, prp, last: `chg_${(s + n).toString(16).padStart(12, '0')}` }
  }
  const readsGrow = async (what: string, run: (n: number) => Promise<(db: Db) => Promise<unknown>>) => {
    const cost = async (n: number) => readBy(await run(n))
    const [one, many] = [await cost(N), await cost(N * TIMES)]
    assert.ok(many < one * TIMES * 4, `${what}: ${N} read ${one} rows, ${N * TIMES} read ${many}`)
  }

  it('a proposal whose undos were undone many times: its purge, and where the last of them comes from', async () => {
    const ctx = { who: await principalOfSession(w, web), clock: w.clock }
    for (const named of [true, false]) {
      await readsGrow(`the purge, named ${named}`, async (n) => {
        const { prp, brain } = await chain(n, named)
        await w.db.query('ANALYZE')
        return async (db) => {
          await purgeProposal({ ...ctx, db }, prp, 'Personal data.')
          const left = await db.one(
            `SELECT (SELECT count(*)::int FROM events WHERE brain_id = $1 AND label LIKE 'Undone%') AS events,
                    (SELECT count(*)::int FROM wiki_log WHERE brain_id = $1 AND kind = 'undo' AND summary <> '[purged proposal]') AS log,
                    (SELECT count(*)::int FROM page_revisions r JOIN pages p ON p.id = r.page_id
                      WHERE p.brain_id = $1 AND r.reason IS NOT NULL) AS reasons`,
            [brain],
          )
          assert.deepEqual({ ...left }, { events: 0, log: 0, reasons: 0 })
        }
      })
      await readsGrow(`the root, named ${named}`, async (n) => {
        const { prp, last } = await chain(n, named)
        await w.db.query('ANALYZE')
        return async (db) => assert.equal(await rootProposal(db, last), prp)
      })
    }
  })

  // Comparing two lists inside a row reads no other row, so here the steps of the plan are counted: every row each part of
  // it gives or refuses, times the elements of the lists its conditions compare a list of that row with (one with one, as PostgreSQL does).
  type Plan = Record<string, unknown> & { Plans?: Plan[] }
  const planSteps = (p: Plan): number => {
    const num = (k: string) => Number(p[k] ?? 0)
    const rows =
      (num('Actual Rows') + num('Rows Removed by Filter') + num('Rows Removed by Join Filter')) *
      num('Actual Loops')
    const conditions = Object.entries(p)
      .filter(([k]) => /(?:Filter|Cond)$/.test(k))
      .map(([, v]) => String(v))
    const listed = [...conditions.join(' ').matchAll(/(?:<@|@>|&&) '\{([^']*)\}'::/g)].reduce(
      (sum, m) => sum + (m[1] ?? '').split(',').length,
      0,
    )
    return rows * Math.max(1, listed) + (p.Plans ?? []).reduce((sum, x) => sum + planSteps(x), 0)
  }
  const stepsOfPlans = async (work: (db: Db) => Promise<unknown>) => {
    let n = 0
    await w.db.tx(async (tx) => {
      const query = async (sql: string, params?: readonly unknown[]) => {
        const [r] = await tx.query<{ 'QUERY PLAN': [{ Plan: Plan }] }>(
          `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${sql}`,
          params,
        )
        n += planSteps((r as { 'QUERY PLAN': [{ Plan: Plan }] })['QUERY PLAN'][0].Plan)
        return tx.query(sql, params)
      }
      await work({ ...tx, query, one: async (sql, params) => (await query(sql, params))[0] } as Db)
    })
    return n
  }

  it('the corrections of a proposal, as many as its undos', async () => {
    const cost = async (n: number) => {
      const { brain, prp } = await chain(n, true)
      const ses = `ses_${brains}`
      await w.db.query(
        `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at)
         VALUES ($1, $2, $3, (SELECT id FROM credentials LIMIT 1), now(), now())`,
        [ses, brain, boss],
      )
      // Each refers to twenty of the changes, as many as an entry may.
      const s = brains * 1_000_000
      const refs = `ARRAY(SELECT ${id('chg', `${s} + $3::int - (i + j) % $3::int`)} FROM generate_series(0, 19) j)`
      const said = `'Why.' || chr(10) || chr(10) || 'Undone parts of change ' || ${id('chg', `${s} + i`)} || ': page/one.'`
      const ent = id('ent', `${s} + i`)
      await w.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, title, content, refs, author_id, norm_hash, created_at, updated_at)
         SELECT ${ent}, $1, $4, 'correction', 'T', ${said}, ${refs}, $2, i::text, now(), now() FROM generate_series(1, $3::int) i`,
        [brain, boss, n, ses],
      )
      await w.db.query(
        `INSERT INTO entry_revisions (entry_id, revision, type, title, content, refs, author_id, created_at)
         SELECT ${ent}, 1, 'correction', 'T', ${said}, ${refs}, $2, now() FROM generate_series(1, $3::int) i WHERE $1 <> $2`,
        [brain, boss, n],
      )
      await w.db.query('ANALYZE')
      return stepsOfPlans(async (db) => assert.equal((await taughtBy(db, brain, prp, [])).length, n))
    }
    const [one, many] = [await cost(N), await cost(N * TIMES)]
    assert.ok(many < one * TIMES * 4, `the corrections: ${N} take ${one} steps, ${N * TIMES} take ${many}`)
  })
})
