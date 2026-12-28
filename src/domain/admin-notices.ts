// What the administrators of an installation are told of each other, so that nobody takes it over in silence: who becomes
// one, or stops being one; and who changed the server its mail goes through, for whoever runs it reads every link for a new
// password. That one does not depend on who was an administrator at that instant: whoever was one lately is told too, and
// whoever becomes one, or comes back as one, while that server is still in use.
import type { Clock } from '../core/clock.ts'
import type { Db } from '../db/db.ts'
import type { Letter } from '../mail/mail.ts'
import { NOTICE_DAYS, notify } from './notices.ts'

// `others`: for every other active administrator. `them`: for whoever it is about, who finds it on coming back if they are
// out. Neither goes to whoever did it.
export async function tellAdmins(
  db: Db,
  clock: Clock,
  o: { by: string[]; about: string; others: string; them?: string },
): Promise<{ letters: Letter[]; told: string[] }> {
  const rows = await db.query<{ id: string }>(
    `SELECT id FROM accounts WHERE is_admin AND kind = 'person' AND status = 'active' AND id <> ALL($1) ORDER BY id`,
    [[...o.by, o.about]],
  )
  const n = { kind: 'admins.changed', brainId: null, subject: 'The administrators of rsc-brain changed' }
  const told = rows.map((r) => r.id)
  const letters = await notify(db, clock, told, { ...n, text: o.others })
  if (o.them && !o.by.includes(o.about))
    letters.push(...(await notify(db, clock, [o.about], { ...n, text: o.them, evenAway: true })))
  return { letters, told }
}

const MAIL = {
  kind: 'mail.changed',
  brainId: null,
  subject: 'The outgoing mail of rsc-brain changed',
}
// No account nor password of the server is named.
function mailWords(who: string, at: Date, host: string | null): string {
  const when = `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`
  // A long name is told by its end: that is whose it is.
  const to = host && (host.length > 100 ? `…${host.slice(-100)}` : host)
  return `${who} ${
    to
      ? `changed the outgoing mail on ${when}: it now goes through ${to}. Whoever runs that server can read every link for a new password.`
      : `removed the outgoing mail on ${when}: nothing is sent until it is set up again.`
  } If you did not expect it, look at the mail settings of the administration.`
}

// At once, to every other administrator, and to whoever was one in the last days, out or not: theirs waits for them, with
// no mail. The letters are for the administrators of now.
export async function tellOfMail(
  db: Db,
  clock: Clock,
  by: { id: string; name: string },
  host: string | null,
): Promise<Letter[]> {
  const now = clock()
  const rows = await db.query<{ id: string; current: boolean }>(
    `SELECT id, is_admin AND status = 'active' AS current FROM accounts
      WHERE kind = 'person' AND id <> $1
        AND ((is_admin AND (status = 'active' OR removed_at > $2)) OR admin_until > $2) ORDER BY id`,
    [by.id, new Date(now.getTime() - NOTICE_DAYS * 86_400_000)],
  )
  const n = { ...MAIL, text: mailWords(by.name, now, host) }
  const of = (current: boolean) => rows.filter((r) => r.current === current).map((r) => r.id)
  await notify(db, clock, of(false), { ...n, evenAway: true })
  return notify(db, clock, of(true), n)
}

// Every link rsc-brain makes, those for a new password too, leads to its address: whoever changes it is told of to the other
// administrators, as whoever changes the mail. They also have to know where to sign in from now on.
export async function tellOfAddress(
  db: Db,
  clock: Clock,
  by: { accountId: string; name: string },
  from: string | null,
  to: string,
): Promise<Letter[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT id FROM accounts WHERE is_admin AND kind = 'person' AND status = 'active' AND id <> $1 ORDER BY id`,
    [by.accountId],
  )
  return notify(
    db,
    clock,
    rows.map((r) => r.id),
    {
      kind: 'address.changed',
      brainId: null,
      subject: 'The address of rsc-brain changed',
      // Two addresses of 300 characters do not fit in a notice: the new one is what they need whole.
      text: `${by.name} changed the address of rsc-brain to ${to.slice(0, 200)} (it was ${from?.slice(0, 100) ?? 'none'}). Links and invitations use it from now on. If you did not expect it, look at Branding in the administration.`,
    },
  )
}

// To someone who is an administrator from now on: the last change of the server, if it is in use, was not theirs and they
// have not read of it. One that waited for them unread comes to today, so its days begin now.
export async function tellLateOfMail(db: Db, clock: Clock, id: string): Promise<void> {
  const last = await db.one<{ by: string | null; name: string | null; at: Date; host: string }>(
    `SELECT i.mail_server_by AS by, a.name, i.mail_server_at AS at, i.mail->>'host' AS host
       FROM installation i LEFT JOIN accounts a ON a.id = i.mail_server_by
      WHERE i.id = 1 AND i.mail IS NOT NULL AND i.mail_server_at IS NOT NULL`,
  )
  if (!last || last.by === id) return
  const had = await db.query<{ id: string; read: boolean }>(
    `SELECT id::text AS id, read_at IS NOT NULL AS read FROM notices
      WHERE account_id = $1 AND kind = 'mail.changed' AND at >= $2 ORDER BY id DESC`,
    [id, last.at],
  )
  if (had.some((n) => n.read)) return
  const waits = had[0]
  if (waits) await db.query('UPDATE notices SET at = $2 WHERE id = $1', [waits.id, clock()])
  else
    await notify(db, clock, [id], {
      ...MAIL,
      text: mailWords(last.name ?? 'rsc-brain', new Date(last.at), last.host),
    })
}
