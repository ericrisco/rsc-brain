// Outgoing mail (spec B4 «Avisos por email»): invitations, reset links, a token about to end, new
// proposals. Sending never blocks what caused it: a failure is logged and shown to the administration.
// The log keeps who, what kind, when and how it ended, never the content (it carries single-use links).
import nodemailer from 'nodemailer'
import { seal, unseal } from '../auth/vault.ts'
import type { Clock } from '../core/clock.ts'
import { afterwards, type Db } from '../db/db.ts'
import { NOBODYS } from '../domain/guards.ts'

// An image that travels inside the mail and is shown by its content id (cid:), never fetched from an address.
export type Inline = { filename: string; content: Buffer; contentType: string; cid: string }
export type Message = { to: string; subject: string; text: string; html?: string; attachments?: Inline[] }
export type Sender = { name: string; address: string }

// What actually delivers a message. The server builds an SMTP one from the settings; tests pass their own.
export type Transport = { send(m: Message & { from: Sender }): Promise<void> }

export type MailSettings = {
  host: string
  port: number
  secure: boolean
  user: string | null
  password: string | null // sealed

  from: Sender
}

// What the domain needs to send: the installation secret (to open the password) and, in tests, a
// transport that replaces SMTP.
export type Outbox = { secret: string | undefined; transport?: (s: MailSettings) => Transport }

export type MailKind = 'invitation' | 'reset' | 'token_expiry' | 'proposal' | 'notice' | 'test'

export async function mailSettings(db: Db): Promise<MailSettings | null> {
  const r = await db.one<{ mail: MailSettings | null }>('SELECT mail FROM installation WHERE id = 1')
  return r?.mail ?? null
}

export async function storeMail(db: Db, s: MailSettings | null): Promise<void> {
  await db.query('UPDATE installation SET mail = $1 WHERE id = 1', [s ? JSON.stringify(s) : null])
}

export const sealPassword = (secret: string | undefined, password: string) =>
  seal(secret, password, 'mail.password')

function smtp(s: MailSettings, secret: string | undefined): Transport {
  const t = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    ...(s.user
      ? { auth: { user: s.user, pass: s.password ? unseal(secret, s.password, 'mail.password') : '' } }
      : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
  return {
    async send(m) {
      // Addresses go as objects, never as text to parse: nothing in a name can add a recipient.
      await t.sendMail({
        from: { name: m.from.name, address: m.from.address },
        to: { name: '', address: m.to },
        subject: m.subject,
        text: m.text,
        ...(m.html ? { html: m.html } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      })
    },
  }
}

export const LOGO_CID = 'logo@rsc-brain'

// The web's light values, the only ones a mail uses.
export const MAIL = {
  ground: '#f9fbfc',
  surface: '#ffffff',
  border: '#e8eaec',
  text: '#131416',
  muted: '#5d5f60',
  accent: '#1b6c80',
} as const

const esc = (t: string) =>
  t
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// Every mail carries the name and logo of the installation (spec B6 CA18, plan G15): the text as it is, and
// beside it the same text in HTML under the logo, attached inline. Nothing in it is fetched from an address,
// so opening a mail tells no server that it was read. Links are http(s) only, written from escaped text.
export async function branded(db: Db, m: Message): Promise<Message> {
  const r = await db.one<{ name: string; logo: Buffer | null; logo_type: string | null }>(
    'SELECT name, logo, logo_type FROM installation WHERE id = 1',
  )
  const name = r?.name?.trim() || 'rsc-brain'
  const logo: Inline | null =
    r?.logo && r.logo_type
      ? {
          filename: `logo.${r.logo_type.split('/')[1] ?? 'png'}`,
          content: r.logo,
          contentType: r.logo_type,
          cid: LOGO_CID,
        }
      : null
  const body = esc(m.text).replace(
    /https?:\/\/[^\s<>"]+/g,
    (u) => `<a href="${u}" style="color:${MAIL.accent};text-decoration:underline">${u}</a>`,
  )
  // The look of the web in a mail: the frame's ground, the text on a white sheet with a hairline edge and 16px
  // corners, the ink and the accent of the web, in the system's face (a mail cannot load the web's reliably).
  // One light version; it says so, so a client in dark mode keeps it legible rather than inverting it.
  const html = [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"></head>',
    `<body style="margin:0;padding:24px 12px;background:${MAIL.ground};color:${MAIL.text};font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">`,
    `<div style="max-width:560px;margin:0 auto;padding:24px;background:${MAIL.surface};border:1px solid ${MAIL.border};border-radius:16px">`,
    `<p style="margin:0 0 20px;font-size:16px;line-height:22px;font-weight:600;color:${MAIL.text}">`,
    logo
      ? `<img src="cid:${LOGO_CID}" alt="" height="32" style="height:32px;width:auto;vertical-align:middle;margin-right:10px">`
      : '',
    `${esc(name)}</p>`,
    `<div style="white-space:pre-wrap;font-size:14px;line-height:22px;color:${MAIL.text}">${body}</div>`,
    '</div></body></html>',
  ].join('')
  return { ...m, html, attachments: logo ? [logo] : [] }
}

// Why a send failed, as a short category: what a mail server says can quote anything (its greeting, the
// address, a token), so its words are neither stored nor shown.
export function mailError(err: unknown): string {
  // The code first: it says what happened; the words can name anything (a host called "auth.example.com").
  const code = String((err as { code?: unknown })?.code ?? '')
  const BY_CODE: Record<string, string> = {
    EAUTH: 'auth failed',
    ECONNREFUSED: 'connection refused',
    EDNS: 'server not found',
    ENOTFOUND: 'server not found',
    EAI_AGAIN: 'server not found',
    ETIMEDOUT: 'timeout',
    ETIMEOUT: 'timeout',
    ETLS: 'TLS',
    EENVELOPE: 'rejected',
    EMESSAGE: 'rejected',
  }
  if (BY_CODE[code]) return BY_CODE[code]
  const text = err instanceof Error ? err.message : String(err)
  if (/ECONNREFUSED|connection refused/i.test(text)) return 'connection refused'
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return 'server not found'
  if (/timed? ?out|greeting never/i.test(text)) return 'timeout'
  if (/certificate|\bTLS\b|\bSSL\b|handshake/i.test(text)) return 'TLS'
  if (/\b535\b|authentication failed|invalid login/i.test(text)) return 'auth failed'
  if (/\b5\d\d\b/.test(text)) return 'rejected'
  return 'failed'
}

// Sends one message, or says why it did not. Never throws: what it tells of is already saved. Without a line in the log
// of mails (no connection free), it is as it was: sent, or not.
export async function send(
  db: Db,
  clock: Clock,
  outbox: Outbox | undefined,
  kind: MailKind,
  m: Message,
  // By another server than the one set up: the one there was before a change.
  via?: MailSettings,
): Promise<{ sent: boolean; error: string | null }> {
  const log = (status: 'sent' | 'failed' | 'skipped', error = '') =>
    afterwards(() =>
      db.query('INSERT INTO mail_log (at, to_addr, kind, status, error) VALUES ($1, $2, $3, $4, $5)', [
        clock(),
        m.to,
        kind,
        status,
        error.slice(0, 500),
      ]),
    )
  try {
    if (m.to.endsWith(NOBODYS)) {
      await log('skipped', 'an address that is nobody’s')
      return { sent: false, error: 'That address is nobody’s.' }
    }
    const s = via ?? (await mailSettings(db))
    if (!s) {
      await log('skipped', 'mail is not set up')
      return { sent: false, error: 'Mail is not set up.' }
    }
    const t = outbox?.transport ? outbox.transport(s) : smtp(s, outbox?.secret)
    const name =
      s.from.name ||
      (await db.one<{ name: string }>('SELECT name FROM installation WHERE id = 1'))?.name ||
      'rsc-brain'
    await t.send({ ...(await branded(db, m)), from: { name, address: s.from.address } })
    await log('sent')
    return { sent: true, error: null }
  } catch (err) {
    const why = mailError(err)
    await log('failed', why)
    return { sent: false, error: why }
  }
}

// Mails written with the change they tell of, and sent once it is saved.
export type Letter = { kind: MailKind; message: Message }
export async function sendAll(
  db: Db,
  clock: Clock,
  outbox: Outbox | undefined,
  letters: Letter[],
  via?: MailSettings,
): Promise<void> {
  for (const l of letters) await send(db, clock, outbox, l.kind, l.message, via)
}

export async function mailConfigured(db: Db): Promise<boolean> {
  return (await mailSettings(db)) !== null
}
