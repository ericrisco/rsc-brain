// Notices (spec B4): what a person sees in the web, and gets by mail when mail is set up. Today: an
// administration added a service account to a brain they curate, the administration joined it or changed who
// curates it, and a token of theirs ends within a week.
import type { Clock } from '../core/clock.ts'
import { invalid } from '../core/errors.ts'
import type { Db } from '../db/db.ts'
import { type Letter, type MailKind, mailConfigured, type Outbox, send } from '../mail/mail.ts'
import type { Ctx } from './context.ts'
import { installation } from './installation.ts'

export const EXPIRY_NOTICE_DAYS = 7
// How long a notice is shown. Older ones stay in the database, neither shown nor counted: nobody comes back to a pile.
export const NOTICE_DAYS = 30
// Of these, whoever was deactivated when they came has the days from their return: who curates or administers, who joined
// or was added, and the mail. And of what they had not read when they left, whatever came in their last days here.
const KEPT_WHILE_AWAY = [
  'curators.changed',
  'admin.joined',
  'service.added',
  'admins.changed',
  'mail.changed',
]
// Which of its notices a person ($1) is shown, whatever they were told: the mail, only while they are an administrator.
const SHOWN = `(n.kind <> 'mail.changed' OR EXISTS (
              SELECT 1 FROM accounts me WHERE me.id = $1 AND me.is_admin AND me.kind = 'person'))`

// Stores the notice, in the transaction of what it tells of, and writes its mails: whoever calls sends them (sendAll)
// once that is saved.
export async function notify(
  db: Db,
  clock: Clock,
  to: string[],
  n: {
    kind: string
    brainId: string | null
    text: string
    subject: string
    mailKind?: MailKind
    // Kept too for whoever is deactivated, to be found when they come back; no mail goes to them.
    evenAway?: boolean
  },
): Promise<Letter[]> {
  const now = clock()
  const letters: Letter[] = []
  for (const id of new Set(to)) {
    const a = await db.one<{ email: string | null; status: string }>(
      'SELECT email, status FROM accounts WHERE id = $1',
      [id],
    )
    if (!a || (a.status !== 'active' && !n.evenAway)) continue
    await db.query('INSERT INTO notices (account_id, at, kind, brain_id, text) VALUES ($1, $2, $3, $4, $5)', [
      id,
      now,
      n.kind,
      n.brainId,
      n.text.slice(0, 500),
    ])
    if (a.email && a.status === 'active') {
      const base = (await installation(db)).publicUrl ?? ''
      letters.push({
        kind: n.mailKind ?? 'notice',
        message: {
          to: a.email,
          subject: n.subject,
          text: `${n.text}\n\nOpen rsc-brain to see it: ${base}/\n`,
        },
      })
    }
  }
  return letters
}

export async function curatorsOf(db: Db, brainId: string): Promise<string[]> {
  const rows = await db.query(
    `SELECT m.account_id FROM memberships m JOIN accounts a ON a.id = m.account_id
      WHERE m.brain_id = $1 AND m.role = 'curator' AND a.status = 'active'`,
    [brainId],
  )
  return rows.map((r) => String(r.account_id))
}

// Every curator of the brain, whoever is deactivated included: they still are when they come back.
export async function allCuratorsOf(db: Db, brainId: string): Promise<string[]> {
  const rows = await db.query(
    "SELECT account_id FROM memberships WHERE brain_id = $1 AND role = 'curator' ORDER BY account_id",
    [brainId],
  )
  return rows.map((r) => String(r.account_id))
}

// A change to who curates a brain is never silent. What the administration does is told to every curator, whoever it
// touches included; what the curators do among themselves, only to those who are away, who find it on coming back.
// `before`: who curated until now. Whoever did it is not told.
export async function tellCurators(
  db: Db,
  clock: Clock,
  o: {
    brainId: string
    before: string[]
    by: string
    everyone: boolean
    // Told of it already, with something else.
    except?: string[]
    subject: string
    text: string
    kind?: string
  },
): Promise<Letter[]> {
  const ids = new Set([...o.before, ...(await allCuratorsOf(db, o.brainId))])
  for (const id of [o.by, ...(o.except ?? [])]) ids.delete(id)
  const away = await db.query("SELECT id FROM accounts WHERE id = ANY($1) AND status <> 'active'", [[...ids]])
  return notify(db, clock, o.everyone ? [...ids] : away.map((r) => String(r.id)), {
    kind: o.kind ?? 'curators.changed',
    brainId: o.brainId,
    subject: o.subject,
    text: o.text,
    evenAway: true,
  })
}

// What the web shows a person: tokens ending within a week (with the way to make another), then the
// latest notices, those not read yet before the others.
export async function myNotices(ctx: Ctx) {
  const now = ctx.clock()
  const soon = new Date(now.getTime() + EXPIRY_NOTICE_DAYS * 86_400_000)
  const tokens = await ctx.db.query(
    `SELECT id, name, last4, expires_at FROM credentials
      WHERE account_id = $1 AND kind = 'token' AND revoked_at IS NULL AND expires_at > $2 AND expires_at <= $3
      ORDER BY expires_at`,
    [ctx.who.accountId, now, soon],
  )
  // The list and the count come from one read of the same days, so they always agree; the list is cut, the count is not.
  const rows = await ctx.db.query(
    `SELECT n.id, n.at, n.kind, n.text, n.read_at, b.slug,
            count(*) FILTER (WHERE n.read_at IS NULL) OVER ()::int AS unread
       FROM notices n LEFT JOIN brains b ON b.id = n.brain_id
      WHERE n.account_id = $1
        AND (n.at > $2 OR EXISTS (
              SELECT 1 FROM accounts me WHERE me.id = $1 AND me.away_until > $2 AND n.at <= me.away_until
                 AND ((n.kind = ANY($3) AND n.at >= me.away_from)
                   -- Two absences joined are one, so what came between them, here, counts as before.
                   OR (n.read_at IS NULL AND n.at > me.away_from - make_interval(hours => $4)
                       AND (n.at <= me.away_from OR n.kind <> 'service.invited')))))
        AND ${SHOWN}
        -- Whom a service brought is named by email: for who curates that brain now, not for who did.
        AND (n.kind <> 'service.invited' OR EXISTS (
              SELECT 1 FROM memberships m
               WHERE m.brain_id = n.brain_id AND m.account_id = $1 AND m.role = 'curator'))
      ORDER BY (n.read_at IS NULL) DESC, n.at DESC, n.id DESC LIMIT 50`,
    [
      ctx.who.accountId,
      new Date(now.getTime() - NOTICE_DAYS * 86_400_000),
      KEPT_WHILE_AWAY,
      NOTICE_DAYS * 24,
    ],
  )
  return {
    expiringTokens: tokens.map((t) => ({
      id: String(t.id),
      name: String(t.name),
      last4: String(t.last4),
      expiresAt: (t.expires_at as Date).toISOString(),
      message: `Your token "${t.name}" ends on ${(t.expires_at as Date).toISOString().slice(0, 10)}.`,
      action: { label: 'Create a new token', method: 'POST', path: '/v1/me/tokens' },
    })),
    unread: Number(rows[0]?.unread ?? 0),
    notices: rows.map((r) => ({
      id: String(r.id),
      at: (r.at as Date).toISOString(),
      kind: String(r.kind),
      brain: r.slug == null ? null : String(r.slug),
      text: String(r.text),
      read: r.read_at != null,
    })),
  }
}

// `ids`: only these of theirs (what a screen showed); without it, all.
export async function markNoticesRead(ctx: Ctx, ids?: unknown): Promise<number> {
  if (
    ids !== undefined &&
    !(
      Array.isArray(ids) &&
      ids.length <= 50 &&
      ids.every((x) => typeof x === 'string' && /^\d{1,18}$/.test(x))
    )
  )
    throw invalid(
      '"ids" is a list of at most 50 notice ids.',
      'Send the ids of GET /v1/me/notices, or none for all.',
    )
  const r = await ctx.db.query(
    // What they are not shown stays unread: they may be one day.
    `UPDATE notices n SET read_at = $2
      WHERE ${SHOWN} AND account_id = $1 AND read_at IS NULL AND ($3::bigint[] IS NULL OR id = ANY($3)) RETURNING id`,
    [ctx.who.accountId, ctx.clock(), ids ?? null],
  )
  return r.length
}

// Once a week before the end, a mail for each token about to end (once per token).
export async function remindExpiringTokens(
  db: Db,
  clock: Clock,
  outbox: Outbox | undefined,
): Promise<number> {
  // Without mail nothing is marked, so the mail still goes once mail is set up.
  if (!(await mailConfigured(db))) return 0
  const now = clock()
  const soon = new Date(now.getTime() + EXPIRY_NOTICE_DAYS * 86_400_000)
  const rows = await db.query(
    `UPDATE credentials c SET expiry_noticed_at = $1
       FROM accounts a
      WHERE a.id = c.account_id AND a.status = 'active' AND a.email IS NOT NULL
        AND c.kind = 'token' AND c.revoked_at IS NULL AND c.expiry_noticed_at IS NULL
        AND c.expires_at > $1 AND c.expires_at <= $2
      RETURNING c.id, c.name, c.expires_at, a.email`,
    [now, soon],
  )
  const base = (await installation(db)).publicUrl ?? ''
  for (const r of rows) {
    const sent = await send(db, clock, outbox, 'token_expiry', {
      to: String(r.email),
      subject: `Your rsc-brain token "${r.name}" ends soon`,
      text: [
        `Your token "${r.name}" ends on ${(r.expires_at as Date).toISOString().slice(0, 10)}.`,
        'Agents that use it will stop working then.',
        '',
        `Create a new one in your profile: ${base}/profile/tokens`,
      ].join('\n'),
    })
    // A send that failed is tried again on the next round.
    if (!sent.sent) await db.query('UPDATE credentials SET expiry_noticed_at = NULL WHERE id = $1', [r.id])
  }
  return rows.length
}
