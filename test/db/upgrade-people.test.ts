// From v0.15.1, with data, to this version: migrations 0049 to 0061 one after the other (0049 drops a column of the pages
// and leaves its notices; 0052 reads the invitations, the accounts and the audit). And what 0049 tells the curators of a
// brain that asked first is on their home, in English and in Spanish: until the people manager no screen showed it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { hashSecret } from '../../src/auth/secrets.ts'
import { migrate } from '../../src/db/migrate.ts'
import { setLocale } from '../../web/src/locale.ts'
import { localizeMessage } from '../../web/src/text.ts'
import { skipPg } from '../helpers/pg.ts'
import { AT, fill014, migrateTo014 } from '../helpers/v014.ts'
import { type World, world } from '../helpers/world.ts'

describe('the update from v0.15.1 to this version', { skip: skipPg }, () => {
  let w: World
  let applied: string[]
  before(async () => {
    w = await world({
      from: async (db) => {
        await migrateTo014(db, '0049')
        await fill014(db)
        await db.query(
          `INSERT INTO accounts (id, kind, email, name, is_admin, status, created_at)
           VALUES ('acc_eric00000', 'person', 'eric@example.com', 'Eric', true, 'active', $1)`,
          [AT],
        )
        for (const [who, by] of [
          ['curator', 'acc_ana000000'],
          ['admin', 'acc_eric00000'],
        ])
          await db.query(
            `INSERT INTO invitations (id, email, token_hash, grants, is_admin, invited_by, created_at, expires_at)
             VALUES ('inv_' || $1, $1 || '@example.com', $2, '[{"brainId":"brn_old000000","role":"reader"}]', $3, $4, $5, '2030-01-01')`,
            [who, hashSecret(String(who)), who === 'admin', by, AT],
          )
        await db.query(
          `INSERT INTO password_resets (token_hash, account_id, created_by, created_at, expires_at) VALUES
             ($1, 'acc_ana000000', 'acc_eric00000', $3, '2030-01-01'), ($2, 'acc_ana000000', NULL, $3, '2030-01-01')`,
          [hashSecret('by an administrator'), hashSecret('asked for'), AT],
        )
        await db.query(
          `INSERT INTO audit (at, actor_id, action, target, outcome, detail)
           VALUES ($1, 'acc_eric00000', 'settings.mail', 'mail', 'ok', 'smtp.example:465 from a@example.com; password set')`,
          [AT],
        )
        applied = await migrate(db)
      },
    })
  })
  after(async () => {
    setLocale('en')
    await w?.close()
  })

  it('0062: the email of every person of until now counts as theirs', async () => {
    const all = await w.db.query('SELECT kind, email, confirmed_email FROM accounts')
    assert.ok(all.some((a) => a.kind === 'person'))
    for (const a of all) assert.equal(a.confirmed_email, a.email)
  })

  it('0062: a link for a new password from before does what it said when it was made: nothing besides', async () => {
    const all = await w.db.query('SELECT used_at, recovers FROM password_resets')
    assert.deepEqual(
      all.map((r) => ({ ...r })),
      [
        { used_at: null, recovers: false },
        { used_at: null, recovers: false },
      ],
    )
    const left = await w.db.query('SELECT 1 FROM accounts WHERE email_unsure')
    assert.equal(left.length, 0, 'nor is anybody in doubt')
  })

  it('all are applied, in their order, and the data is there', async () => {
    assert.deepEqual(applied, [
      '0049_trust_valid_keys',
      '0050_one_ranking',
      '0051_health_ok',
      '0052_invitation_givers',
      '0060_undone_sources',
      '0061_sleep',
      '0062_confirmed_email',
      '0063_cleanup',
    ])
    const n = await w.db.one(
      'SELECT (SELECT count(*)::int FROM pages) AS pages, (SELECT count(*)::int FROM invitations) AS invitations',
    )
    assert.deepEqual({ ...n }, { pages: 3, invitations: 2 })
    const open = await w.db.query('SELECT id, is_admin, link_by, revoked_at FROM invitations ORDER BY id')
    assert.deepEqual(
      open.map((i) => ({ ...i })),
      [
        { id: 'inv_admin', is_admin: false, link_by: 'acc_eric00000', revoked_at: null },
        { id: 'inv_curator', is_admin: false, link_by: 'acc_ana000000', revoked_at: null },
      ],
    )
    const i = await w.db.one('SELECT mail_server_by AS by, mail_server_at AS at FROM installation')
    assert.deepEqual([i?.by, i?.at], ['acc_eric00000', AT])
  })
  it('the invitations still open, each with the brain it named', async () => {
    for (const token of ['curator', 'admin']) {
      const r = await w.raw('POST', '/v1/invitations/look', { body: { token } })
      assert.equal(r.status, 200, r.text)
    }
  })
  it('a curator of a brain that asked first is told on their home, in both languages', async () => {
    const r = await w.callWeb(await w.web('acc_ana000000'), 'GET', '/v1/me/notices')
    assert.equal(r.status, 200, r.text)
    const { unread, notices } = r.body as unknown as {
      unread: number
      notices: Array<{ kind: string; text: string; read: boolean }>
    }
    const said = notices.filter((n) => n.kind === 'wiki_mode' && !n.read).map((n) => n.text)
    assert.equal(unread, 2)
    assert.deepEqual(said.sort(), [
      'The wiki of "Old" now applies agents\' changes at once, with undo. To make a page wait for a curator, protect it.',
      'The wiki of "old" no longer asks before it applies what agents change: it applies at once, with undo. What was already waiting still waits for a curator. To make a page wait, protect it.',
    ])
    setLocale('es')
    assert.deepEqual(said.map(localizeMessage), [
      'La wiki de «Old» aplica ahora al momento los cambios de los agentes, y se pueden deshacer. Para que una página espere a un curador, protégela.',
      'La wiki de «old» ya no pregunta antes de aplicar lo que cambian los agentes: se aplica al momento, y se puede deshacer. Lo que ya esperaba sigue esperando a un curador. Para que una página espere, protégela.',
    ])
  })
})
