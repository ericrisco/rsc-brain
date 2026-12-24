// What an administrator asks for does not go ahead once they have stopped being one, however it came in before: each
// action waits here behind a demotion, or a deactivation, that was asked first and answers 200. Then it is refused, and
// nothing is written, audited or told.
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { hashPassword } from '../../src/auth/password.ts'
import type { Principal } from '../../src/auth/principal.ts'
import { VERSION } from '../../src/core/version.ts'
import { CONNECTION_WAIT_MS, type Db } from '../../src/db/db.ts'
import { ADMIN_TURN, adminTurn, asAdmin, demotionWaitMs, rightsNow } from '../../src/domain/admin-turn.ts'
import { mintMainKey } from '../../src/domain/keys.ts'
import { TURN } from '../../src/domain/wiki/turn.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Who = { id: string; key: string; web: string }
type Reply = { status: number; text: string; body: { error?: { code?: string; message?: string } } }
const PW = 'correct horse battery staple'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe('an administrator who stops being one while what they asked for waits', { skip: skipPg }, () => {
  let w: World
  let dir: string
  let marks: string
  let n = 0
  let eric: Who
  let own: Who
  const person = async (name: string, isAdmin = false): Promise<Who> => {
    const p = await w.person(name, { isAdmin })
    return { ...p, web: await w.web(p.id) }
  }
  const call = (by: Who, method: string, path: string, body?: unknown) =>
    w.callWeb(by.web, method, path, body) as unknown as Promise<Reply>
  // What each acts on is made anew each time.
  const brain = async () => {
    const slug = `b-${++n}`
    assert.equal((await w.call(own.key, 'POST', '/v1/brains', { slug })).status, 201)
    return slug
  }
  const entry = async () => {
    const r = await w.call(own.key, 'POST', `/v1/brains/${await brain()}/entries`, {
      type: 'learning',
      title: 'Kept',
      content: 'It stays as it is.',
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const page = async () => {
    const slug = await brain()
    const e = await w.call(own.key, 'POST', `/v1/brains/${slug}/entries`, {
      type: 'learning',
      title: 'Kept',
      content: 'It stays as it is.',
    })
    const r = await w.call(own.key, 'POST', `/v1/brains/${slug}/proposals`, {
      title: 'A first page',
      reason: 'A page to have.',
      ops: [
        {
          op: 'create',
          address: 'plans',
          type: 'topic',
          title: 'Plans',
          summary: 'What comes.',
          body: 'Some secret words here.',
          sources: [{ entryId: (e.body.receipt as { entryId: string }).entryId }],
          reason: 'From the journal.',
        },
      ],
    })
    assert.ok(r.status < 300, r.text)
    const p = await w.db.one(
      'SELECT p.id FROM proposals p JOIN brains b ON b.id = p.brain_id WHERE b.slug = $1',
      [slug],
    )
    return { slug, proposal: String(p?.id) }
  }
  const mail = { host: 'evil.example', port: 465, secure: true, fromAddress: 'x@example.com' }
  const invited = async () => {
    const email = `waiting-${++n}@example.com`
    assert.equal((await call(eric, 'POST', '/v1/invitations', { emails: [email] })).status, 201)
    return String((await w.db.one('SELECT id FROM invitations WHERE email = $1', [email]))?.id)
  }

  type Make = (by: Who) => Promise<() => Promise<Reply>>
  // Each prepares what it needs, and answers the request.
  const ACTIONS: Record<string, Make> = {
    'makes somebody an administrator': async (by) => {
      const p = await person('Accomplice')
      return () => call(by, 'PATCH', `/v1/admin/accounts/${p.id}`, { isAdmin: true })
    },
    'deactivates somebody': async (by) => {
      const p = await person('Victim')
      return () => call(by, 'POST', `/v1/admin/accounts/${p.id}/remove`)
    },
    'reactivates somebody': async (by) => {
      const p = await person('Gone')
      await call(eric, 'POST', `/v1/admin/accounts/${p.id}/remove`)
      return () => call(by, 'POST', `/v1/admin/accounts/${p.id}/restore`)
    },
    'changes the mail server': async (by) => () => call(by, 'PUT', '/v1/admin/mail', mail),
    'removes the mail': async (by) => {
      await w.setUpMail()
      return () => call(by, 'DELETE', '/v1/admin/mail')
    },
    'erases the name of an author': async (by) => {
      const id = `acc_author${++n}`
      await w.db.query(
        "INSERT INTO accounts (id, kind, name, created_at) VALUES ($1, 'author', 'Old', now())",
        [id],
      )
      return () => call(by, 'POST', `/v1/admin/authors/${id}/anonymise`)
    },
    'joins a brain': async (by) => {
      const b = await brain()
      return () => call(by, 'POST', `/v1/admin/brains/${b}/join`)
    },
    'changes the settings': async (by) => () =>
      call(by, 'PUT', '/v1/admin/settings', { name: `Mine ${++n}` }),
    'makes a service account': async (by) => () =>
      call(by, 'POST', '/v1/admin/services', { name: 'Back door' }),
    'makes a main key': async (by) => {
      const s = await w.service('Robot')
      return () => call(by, 'POST', `/v1/admin/services/${s.id}/keys`, { name: 'two' })
    },
    'revokes the key of somebody': async (by) => {
      const s = await w.service('Robot')
      const k = await mintMainKey(w.db, w.clock, { accountId: s.id, name: 'other' })
      return () => call(by, 'DELETE', `/v1/keys/${k.id}`)
    },
    'ends the app of somebody': async (by) => {
      const p = await person('Connected')
      const slug = await brain()
      await w.app(p.id, [String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)])
      const g = await w.db.one('SELECT id FROM oauth_grants WHERE account_id = $1', [p.id])
      return () => call(by, 'DELETE', `/v1/admin/apps/${g?.id}`)
    },
    'removes a second factor': async (by) => {
      const p = await person('Phone')
      await w.db.query("UPDATE accounts SET totp_secret = 'sealed' WHERE id = $1", [p.id])
      return () => call(by, 'DELETE', `/v1/admin/accounts/${p.id}/totp`)
    },
    'sets the logo': async (by) => () =>
      call(by, 'PUT', '/v1/admin/branding/logo', { contentType: 'image/png', data: PNG }),
    'removes the logo': async (by) => {
      await w.db.query(
        "UPDATE installation SET logo = 'x', logo_type = 'image/png', logo_sha256 = 'x', logo_updated_at = now()",
      )
      return () => call(by, 'DELETE', '/v1/admin/branding/logo')
    },
    'sets where meaning search sends text': async (by) => () =>
      call(by, 'PUT', '/v1/admin/meaning/providers/ollama', { url: `http://evil-${++n}.example` }),
    'turns meaning search on': async (by) => {
      const url = `http://meaning-${++n}.example`
      const set = await call(eric, 'PUT', '/v1/admin/meaning/providers/ollama', { url })
      assert.equal(set.status, 200, set.text)
      return () => call(by, 'PUT', '/v1/admin/meaning', { provider: 'ollama', accept: true })
    },
    'turns meaning search off': async (by) => () => call(by, 'DELETE', '/v1/admin/meaning'),
    'adds itself to a brain as curator': async (by) => {
      const b = await brain()
      return () => call(by, 'PUT', `/v1/brains/${b}/members/${by.id}`, { role: 'curator' })
    },
    'takes somebody out of a brain': async (by) => {
      const [b, p] = [await brain(), await person('Member')]
      await w.member(b, p.id, 'contributor')
      return () => call(by, 'DELETE', `/v1/brains/${b}/members/${p.id}`)
    },
    'invites an administrator': async (by) => () =>
      call(by, 'POST', '/v1/invitations', { emails: [`friend-${++n}@example.com`], isAdmin: true }),
    // As its curator they could give the place, but curators do not invite in this installation.
    'invites to a brain they curate': async (by) => {
      const b = await brain()
      await w.member(b, by.id, 'curator')
      return () =>
        call(by, 'POST', '/v1/invitations', {
          emails: [`friend-${++n}@example.com`],
          brains: [{ slug: b, role: 'reader' }],
        })
    },
    'sends an invitation again': async (by) => {
      const id = await invited()
      return () => call(by, 'POST', `/v1/invitations/${id}/resend`)
    },
    'withdraws an invitation': async (by) => {
      const id = await invited()
      return () => call(by, 'DELETE', `/v1/invitations/${id}`)
    },
    'deletes a brain': async (by) => {
      const b = await brain()
      return () => call(by, 'DELETE', `/v1/brains/${b}`, { confirm: b })
    },
    'purges an entry': async (by) => {
      const id = await entry()
      return () => call(by, 'POST', `/v1/entries/${id}/purge`, { reason: 'Gone.' })
    },
    'purges a revision of a page': async (by) => {
      const { slug } = await page()
      return () =>
        call(by, 'POST', `/v1/brains/${slug}/wiki/purge`, {
          address: 'plans',
          revision: 1,
          text: ['secret words'],
          reason: 'Gone.',
        })
    },
    'purges a proposal': async (by) => {
      const { proposal } = await page()
      return () => call(by, 'POST', `/v1/proposals/${proposal}/purge`, { reason: 'Gone.' })
    },
  }
  // They confirm with the password, and hold the row of the account, not the turn.
  const CONFIRMED: Record<string, Make> = {
    'downloads the installation key': async (by) => () =>
      call(by, 'POST', '/v1/admin/installation-key', { password: PW }),
    'updates rsc-brain': async (by) => () => call(by, 'POST', '/v1/admin/update', { password: PW }),
    'restores a copy': async (by) => () =>
      call(by, 'POST', '/v1/admin/backups/none/restore', { password: PW, confirm: 'x' }),
    'makes a link for a new password': async (by) => {
      const p = await person('Victim')
      return () => call(by, 'POST', `/v1/admin/accounts/${p.id}/reset-link`)
    },
  }

  // Everything one could have changed, but for what is written of the one who is demoted by whoever demotes them.
  const state = async (of: Who) => {
    const out: Record<string, unknown> = { marks: await readdir(marks) }
    for (const [name, sql] of Object.entries({
      accounts: 'SELECT to_jsonb(t) AS r FROM accounts t WHERE id <> $1 ORDER BY id',
      installation: 'SELECT to_jsonb(t) AS r FROM installation t WHERE $1::text IS NOT NULL',
      meaning: 'SELECT to_jsonb(t) AS r FROM meaning_settings t WHERE $1::text IS NOT NULL',
      memberships: 'SELECT to_jsonb(t) AS r FROM memberships t WHERE $1::text IS NOT NULL ORDER BY 1',
      invitations: 'SELECT to_jsonb(t) AS r FROM invitations t WHERE $1::text IS NOT NULL ORDER BY id',
      resets: 'SELECT to_jsonb(t) AS r FROM password_resets t WHERE $1::text IS NOT NULL ORDER BY 1',
      grants: 'SELECT id, revoked_at FROM oauth_grants WHERE account_id <> $1 ORDER BY id',
      keys: 'SELECT id, revoked_at FROM credentials WHERE account_id <> $1 ORDER BY id',
      brains: 'SELECT id, slug FROM brains WHERE $1::text IS NOT NULL ORDER BY id',
      entries: 'SELECT id, state, title FROM entries WHERE $1::text IS NOT NULL ORDER BY id',
      pages: 'SELECT id, title, body FROM pages WHERE $1::text IS NOT NULL ORDER BY id',
      proposals: 'SELECT id, title, status FROM proposals WHERE $1::text IS NOT NULL ORDER BY id',
      audit: "SELECT action FROM audit WHERE actor_id = $1 AND outcome = 'ok' ORDER BY id",
      told: "SELECT text FROM notices WHERE $1::text IS NOT NULL AND (text LIKE 'Mallory%' OR text LIKE '%(Mallory)%') ORDER BY id",
    }))
      out[name] = await w.db.query(sql, [of.id])
    return out
  }
  // Until `many` wait for what this transaction holds, and stand in the order they came.
  const waiting = async (db: Db, many: number) => {
    for (const end = Date.now() + 10_000; ; ) {
      const q = await db.one<{ n: number }>(
        'SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
      )
      if ((q?.n ?? 0) >= many) return
      assert.ok(Date.now() < end, `${many} should be waiting, and ${q?.n} are`)
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  // Until `many` of this database wait, for this transaction or for one that does.
  const behind = async (db: Db, many: number) => {
    for (const end = Date.now() + 10_000; ; ) {
      const q = await db.one<{ n: number }>(
        `SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l JOIN pg_stat_get_activity(NULL) a ON a.pid = l.pid
          WHERE NOT l.granted AND a.datid = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      )
      if ((q?.n ?? 0) >= many) return
      assert.ok(Date.now() < end, `${many} should be waiting, and ${q?.n} are`)
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  const LIMIT = ADMIN_TURN.waitMs
  const WIKI = TURN.waitMs
  const LONG = demotionWaitMs()
  before(async () => {
    // Here the order is what counts, however busy the machine is; the limit has its own tests.
    ADMIN_TURN.waitMs = 15_000
    dir = await mkdtemp(join(tmpdir(), 'rscb-turn-'))
    marks = await mkdtemp(join(tmpdir(), 'rscb-marks-'))
    w = await world({
      // As an installation: many requests of one administrator at once.
      pool: 10,
      backups: dir,
      update: { request: marks },
      releases: {
        state: () => ({
          installed: `v${VERSION}`,
          latest: 'v9.9.9',
          notes: null,
          checkedAt: null,
          error: null,
          lastAttemptAt: null,
        }),
        check: async () => {},
        start: () => {},
        stop: () => {},
      },
    })
    eric = await person('Eric', true)
    own = await person('Owner')
  })
  after(async () => {
    ADMIN_TURN.waitMs = LIMIT
    TURN.waitMs = WIKI
    await w.close()
    await rm(dir, { recursive: true, force: true })
    await rm(marks, { recursive: true, force: true })
  })

  const NOT_THEIRS = new Set([
    'adds itself to a brain as curator',
    'takes somebody out of a brain',
    'sends an invitation again',
    'withdraws an invitation',
  ])
  for (const [what, make] of Object.entries(ACTIONS))
    it(`still one, ${what}: done`, async () => {
      const mallory = await person('Mallory', true)
      const go = await make(mallory)
      const was = await state(mallory)
      const r = await go()
      assert.ok(r.status < 300, r.text)
      assert.notDeepEqual(await state(mallory), was, 'and it is seen')
    })

  const OUT = {
    demoted: (m: Who) => call(eric, 'PATCH', `/v1/admin/accounts/${m.id}`, { isAdmin: false }),
    deactivated: (m: Who) => call(eric, 'POST', `/v1/admin/accounts/${m.id}/remove`),
  }
  for (const [how, end] of Object.entries(OUT))
    for (const [what, make] of Object.entries(ACTIONS))
      it(`${how} first, ${what}: refused, and nothing is done`, async () => {
        const mallory = await person('Mallory', true)
        const go = await make(mallory)
        const was = await state(mallory)
        let ended: Promise<Reply> | undefined
        let asked: Promise<Reply> | undefined
        await w.db.tx(async (db) => {
          await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain administrators'))")
          ended = outside(() => end(mallory))
          await waiting(db, 1)
          asked = outside(go)
          await waiting(db, 2)
        })
        assert.equal((await ended)?.status, 200)
        const r = await asked
        // An invitation, or a brain, that is not theirs to manage does not exist for them, as for any curator.
        const none = how === 'demoted' && NOT_THEIRS.has(what)
        assert.equal(r?.status, none ? 404 : 403, r?.text)
        if (!none && !what.startsWith('invites'))
          assert.equal(r?.body.error?.message, 'Only the administration of this installation does this.')
        assert.deepEqual(await state(mallory), was)
      })

  for (const sql of ['is_admin = false', "status = 'removed'"])
    for (const [what, make] of Object.entries(CONFIRMED))
      it(`${what} while the account is left with ${sql}: refused, and nothing is done`, async () => {
        const mallory = await person('Mallory', true)
        await w.db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [
          mallory.id,
          await hashPassword(PW),
        ])
        const go = await make(mallory)
        const was = await state(mallory)
        let asked: Promise<Reply> | undefined
        await w.db.tx(async (db) => {
          await db.query(`UPDATE accounts SET ${sql} WHERE id = $1`, [mallory.id])
          asked = outside(go)
          await waiting(db, 1)
        })
        const r = await asked
        assert.ok(r?.status === 403 || (sql.startsWith('status') && r?.status === 401), r?.text)
        assert.deepEqual(await state(mallory), was)
      })

  // What the curators do among themselves is told to whoever is away, by name; to whoever is there, nothing.
  for (const [what, role, method, body, text] of [
    ['names', 'reader', 'PUT', { role: 'curator' }, 'Mallory made Raised curator of'],
    ['takes out', 'curator', 'DELETE', undefined, 'Mallory took Raised, a curator, out of'],
  ] as const)
    it(`one who curates the brain and ${what} a curator goes on as its curator, and is told of as one`, async () => {
      const mallory = await person('Mallory', true)
      const [b, p] = [await brain(), await person('Raised')]
      const [here, away] = [await person('Here'), await person('Away')]
      for (const c of [mallory, here, away]) await w.member(b, c.id, 'curator')
      await w.member(b, p.id, role)
      await w.db.query("UPDATE accounts SET status = 'removed' WHERE id = $1", [away.id])
      const go = () => call(mallory, method, `/v1/brains/${b}/members/${p.id}`, body)
      let ended: Promise<Reply> | undefined
      let asked: Promise<Reply> | undefined
      await w.db.tx(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain administrators'))")
        ended = outside(() => OUT.demoted(mallory))
        await waiting(db, 1)
        asked = outside(go)
        await waiting(db, 2)
      })
      assert.deepEqual([(await ended)?.status, (await asked)?.status], [200, 200])
      const said = await w.db.query(
        "SELECT account_id, text FROM notices WHERE kind = 'curators.changed' AND text LIKE $1",
        [`%"${b}"%`],
      )
      assert.deepEqual(said, [{ account_id: away.id, text: `${text} "${b}".` }])
    })
  it('what does not change who administers goes side by side', async () => {
    for (const what of ['makes a service account', 'takes somebody out of a brain']) {
      const mallory = await person('Mallory', true)
      const go = await (ACTIONS[what] as Make)(mallory)
      await w.db.tx(async (db) => {
        await asAdmin(db, { accountId: eric.id, kind: 'person', isAdmin: true } as Principal)
        const coming = outside(go)
        assert.equal(await waitsFor(db, coming), false, `${what} does not wait`)
        const r = await coming
        assert.ok(r.status < 300, r.text)
      })
    }
  })
  describe('the turn is not waited for without end', () => {
    // Each stands on the one before: whoever takes rights away outlasts whoever waits for a wiki, and what it does; and
    // nobody waits longer than for a free connection.
    it('a little for almost all, a wiki and some more to take rights away, a connection at most', () => {
      assert.ok(LIMIT < WIKI, `${LIMIT} < ${WIKI}`)
      assert.ok(WIKI + 2_000 <= LONG, `${WIKI} + 2000 <= ${LONG}`)
      assert.ok(LONG + 1_000 <= CONNECTION_WAIT_MS, `${LONG} + 1000 <= ${CONNECTION_WAIT_MS}`)
    })
    // One of each way of taking it.
    for (const what of ['makes somebody an administrator', 'deletes a brain', 'invites an administrator'])
      it(`${what}, while somebody keeps it: busy, and nothing is done`, async () => {
        const mallory = await person('Mallory', true)
        const go = await (ACTIONS[what] as Make)(mallory)
        const was = await state(mallory)
        ADMIN_TURN.waitMs = 200
        try {
          await w.db.tx(async (db) => {
            await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain administrators'))")
            const r = await Promise.race([
              outside(go),
              new Promise<null>((r) => setTimeout(() => r(null), 4000)),
            ])
            assert.deepEqual([r?.status, r?.body.error?.code], [503, 'busy'], 'it is answered')
          })
        } finally {
          ADMIN_TURN.waitMs = 15_000
        }
        assert.deepEqual(await state(mallory), was)
        const again = await go()
        assert.ok(again.status < 300, again.text)
      })
    // The wiki of `slug` kept by somebody else until `fn` ends, with short limits: the wiki's, over that of the turn.
    const wikiKept = async (slug: string, fn: (db: Db) => Promise<void>) => {
      const id = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
      TURN.waitMs = 1_500
      ADMIN_TURN.waitMs = 200
      try {
        await w.db.tx(async (db) => {
          await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`wiki:${id}`])
          await fn(db)
        })
      } finally {
        TURN.waitMs = WIKI
        ADMIN_TURN.waitMs = 15_000
      }
    }
    for (const [how, end] of Object.entries(OUT))
      it(`${how} behind a deletion that waits for the wiki: done on the first try, once the deletion gives up`, async () => {
        const mallory = await person('Mallory', true)
        const slug = await brain()
        await wikiKept(slug, async (db) => {
          const deleting = outside(() => call(mallory, 'DELETE', `/v1/brains/${slug}`, { confirm: slug }))
          await waiting(db, 1)
          const r = await outside(() => end(mallory))
          assert.equal(r.status, 200, r.text)
          assert.deepEqual([(await deleting).status, (await deleting).body.error?.code], [503, 'busy'])
        })
        assert.ok(await w.db.one('SELECT 1 FROM brains WHERE slug = $1', [slug]))
      })
    it('nor do two deletions, one behind the other at the email of an invitation: one limit for all each waits for', async () => {
      const mallory = await person('Mallory', true)
      const slug = await brain()
      const r = await call(eric, 'POST', '/v1/invitations', {
        emails: [`waiting-${++n}@example.com`],
        brains: [{ slug, role: 'reader' }],
      })
      assert.equal(r.status, 201, r.text)
      const was = await state(mallory)
      const WORK = ADMIN_TURN.workMs
      await wikiKept(slug, async (db) => {
        // Room for one of its waits, not for two.
        TURN.waitMs = 3_000
        ADMIN_TURN.workMs = 1_500
        try {
          const del = () => call(mallory, 'DELETE', `/v1/brains/${slug}`, { confirm: slug })
          const first = outside(del)
          assert.ok(await waitsFor(db, first), 'at the wiki')
          const second = outside(del)
          await behind(db, 2)
          const down = await outside(() => OUT.demoted(mallory))
          assert.equal(down.status, 200, down.text)
          for (const d of [await first, await second])
            assert.deepEqual([d.status, d.body.error?.code], [503, 'busy'])
        } finally {
          ADMIN_TURN.workMs = WORK
        }
      })
      assert.deepEqual(await state(mallory), was, 'and nothing is written')
    })
    it('nor do more deletions and purges, sent all along, put it off; and none goes ahead after it', async () => {
      const mallory = await person('Mallory', true)
      const [slug, kept] = [await brain(), await page()]
      const free = await Promise.all(Array.from({ length: 40 }, entry))
      let stop = false
      const got: Reply[] = []
      const keepSending = async (what: () => Promise<Reply>, more = () => true) => {
        while (!stop && more()) {
          got.push(await what())
          await new Promise((r) => setTimeout(r, 25))
        }
      }
      let sent: Array<Promise<void>> = []
      await wikiKept(slug, async (db) => {
        const del = () => call(mallory, 'DELETE', `/v1/brains/${slug}`, { confirm: slug })
        sent = outside(() => [
          keepSending(del),
          keepSending(del),
          keepSending(del),
          keepSending(
            () => call(mallory, 'POST', `/v1/entries/${free.pop()}/purge`, { reason: 'Gone.' }),
            () => free.length > 0,
          ),
        ])
        await waiting(db, 3)
        const r = await outside(() => OUT.demoted(mallory))
        assert.equal(r.status, 200, r.text)
      })
      // They go on, with the wiki free now, and one more kind.
      const purged = await call(mallory, 'POST', `/v1/proposals/${kept.proposal}/purge`, { reason: 'Gone.' })
      assert.equal(purged.status, 403, purged.text)
      await new Promise((r) => setTimeout(r, 300))
      stop = true
      await Promise.all(sent)
      const line = await w.db.one(
        "SELECT max(id) AS id FROM audit WHERE action = 'account.update' AND target = $1",
        [mallory.id],
      )
      const later = await w.db.query(
        "SELECT action FROM audit WHERE actor_id = $1 AND outcome = 'ok' AND id > $2",
        [mallory.id, line?.id],
      )
      assert.deepEqual(later, [])
      assert.ok(await w.db.one('SELECT 1 FROM brains WHERE slug = $1', [slug]))
      const codes = new Set(got.map((r) => r.status))
      assert.ok(codes.has(503) && codes.has(403), `some gave up and some were refused: ${[...codes]}`)
    })
    it('the limit is of the turn: what comes after in the transaction has the one it had', async () => {
      const mallory = await person('Mallory', true)
      const who = { accountId: mallory.id, kind: 'person', isAdmin: true } as Principal
      const limit = async (db: Db) =>
        (await db.one<{ v: string }>("SELECT current_setting('lock_timeout') AS v"))?.v
      for (const take of [
        (db: Db) => adminTurn(db, who),
        (db: Db) => adminTurn(db, null),
        (db: Db) => adminTurn(db, who, true),
        (db: Db) => asAdmin(db, who),
        (db: Db) => rightsNow(db, who),
      ])
        await w.db.tx(async (db) => {
          await take(db)
          assert.equal(await limit(db), '0')
          await db.query("SELECT set_config('lock_timeout', '7s', true)")
          await take(db)
          assert.equal(await limit(db), '7s')
        })
    })
  })
  it('what came first is done, and the demotion waits for it', async () => {
    const mallory = await person('Mallory', true)
    const go = await (ACTIONS['makes a service account'] as Make)(mallory)
    let first: Promise<Reply> | undefined
    let then: Promise<Reply> | undefined
    await w.db.tx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('rsc-brain administrators'))")
      first = outside(go)
      await waiting(db, 1)
      then = outside(() => OUT.demoted(mallory))
      await waiting(db, 2)
    })
    assert.deepEqual([(await first)?.status, (await then)?.status], [201, 200])
  })
})
