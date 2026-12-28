// Search by meaning (spec B3 «Búsqueda por significado»): optional and off by default. The administration
// turns it on in the web, choosing a provider and accepting that text is sent to it. A curator can
// exclude a brain: its vectors go and nothing more of it is sent. While existing text is processed,
// what is not processed yet is still found by words; a provider that fails never fails a search.

import { seal } from '../auth/vault.ts'
import { AppError, invalid, notFound } from '../core/errors.ts'
import { afterwards, type Db, type Row } from '../db/db.ts'
import { searchFeatures } from '../db/extensions.ts'
import { type Provider, ProviderError, type Providers, SEND_CHARS } from '../meaning/providers.ts'
import {
  applyStored,
  checkDestination,
  destinationOf,
  environmentOf,
  follow,
  keyOpens,
  lockSettings,
  stored,
  storedProviders,
} from '../meaning/stored.ts'
import { asAdmin } from './admin-turn.ts'
import { audit } from './audit.ts'
import type { Ctx } from './context.ts'
import { sentOf, WHOLE } from './pieces.ts'
import { webOnly } from './wiki/review.ts'

export const WARNING =
  'The text of entries and pages, and of what is searched for, will be sent to this provider to compute its meaning. What is sent cannot be taken back.'

// Below this similarity, a result is not "about the same thing".
export const MIN_SIMILARITY = 0.3
// How long a search waits for the provider before it goes on by words only.
export const QUERY_TIMEOUT_MS = 3000
export const BATCH = 32

export type MeaningSettings = {
  enabled: boolean
  provider: string | null
  model: string | null
  acceptedBy: string | null
  acceptedAt: string | null
  // Somebody turned it on, or left it off, once: until then the administration is asked.
  decided: boolean
}

export async function meaningSettings(db: Db): Promise<MeaningSettings> {
  const r = await db.one<Row>('SELECT * FROM meaning_settings WHERE id = 1')
  return {
    enabled: Boolean(r?.enabled),
    provider: r?.provider == null ? null : String(r.provider),
    model: r?.model == null ? null : String(r.model),
    acceptedBy: r?.accepted_by == null ? null : String(r.accepted_by),
    acceptedAt: r?.accepted_at == null ? null : (r.accepted_at as Date).toISOString(),
    decided: r?.changed_at != null,
  }
}

function adminInWeb(ctx: Ctx): void {
  webOnly(ctx)
  if (!ctx.who.isAdmin) {
    throw new AppError(
      403,
      'forbidden',
      'Only the administration turns meaning search on or off.',
      'Ask the administration of this installation.',
    )
  }
}

// What can be sent: active entries and pages not retired, of brains not excluded.
const EMBEDDABLE = `
  SELECT 'entry' AS kind, e.id, e.brain_id, e.title || E'\\n' || e.content AS text, e.title, NULL AS summary, e.content AS body
    FROM entries e WHERE e.state = 'active'
  UNION ALL
  SELECT 'page', p.id, p.brain_id, p.title || E'\\n' || p.summary || E'\\n' || p.body, p.title, p.summary, p.body
    FROM pages p WHERE p.status <> 'retired'`

// A text is done when it has the vectors of what it says now: those of its pieces, or, when it is short, the one it had
// from before there were pieces.
const DONE = `EXISTS (SELECT 1 FROM meaning_vectors v
                 WHERE v.kind = x.kind AND v.target_id = x.id AND v.provider = $1 AND v.model = $2
                   AND v.text_hash = md5(x.text) AND (v.pieces IS NOT NULL OR length(x.text) <= ${WHOLE}))`

const NOT_EXCLUDED = `NOT EXISTS (SELECT 1 FROM wiki_settings ws WHERE ws.brain_id = x.brain_id AND ws.meaning_excluded)`

export async function meaningProgress(db: Db, s: MeaningSettings): Promise<{ done: number; total: number }> {
  const r = await db.one<{ total: number; done: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE ${DONE})::int AS done
       FROM (${EMBEDDABLE}) x WHERE ${NOT_EXCLUDED}`,
    [s.provider ?? '', s.model ?? ''],
  )
  return { done: r?.done ?? 0, total: r?.total ?? 0 }
}

// The providers this installation knows, and where each one's key or address comes from: set in the web
// ("settings"), the server's environment, or nowhere yet. A key is named by its last 4 characters only.
export const PROVIDERS = [
  { name: 'openai', label: 'OpenAI', needs: 'key' },
  { name: 'ollama', label: 'Ollama', needs: 'url' },
] as const
type ProviderName = (typeof PROVIDERS)[number]['name']

// The address of a provider from the server's environment is shown as scheme, host and port only: its path,
// query or credentials may hold what the environment keeps to itself.
function originOf(url: string | null | undefined): { url: string | null; hidden: boolean } {
  if (!url) return { url: null, hidden: false }
  try {
    const u = new URL(url)
    const origin = `${u.protocol}//${u.host}`
    return { url: origin, hidden: url.replace(/\/+$/, '') !== origin }
  } catch {
    return { url: null, hidden: true }
  }
}

async function providerViews(ctx: Ctx) {
  const st = await stored(ctx.db)
  const env = environmentOf(ctx.meaning ?? {})
  return PROVIDERS.map((p) => {
    const set = p.name === 'openai' ? st.openaiKey !== null : st.ollamaUrl !== null
    const source = set ? 'settings' : env[p.name] ? 'environment' : null
    const live = ctx.meaning?.[p.name]
    const fromEnv = p.needs === 'url' && !set ? originOf(env[p.name]?.url) : null
    return {
      name: p.name,
      label: p.label,
      needs: p.needs,
      source,
      last4: p.needs === 'key' ? (set ? st.openaiLast4 : (env[p.name]?.last4 ?? null)) : null,
      url: p.needs === 'url' ? (set ? st.ollamaUrl : (fromEnv?.url ?? null)) : null,
      urlHidden: fromEnv?.hidden ?? false,
      // Set here but sealed with another installation secret: it cannot be used; the environment's, if any, is.
      unreadable: p.name === 'openai' && set && !keyOpens(ctx.mail?.secret, st.openaiKey),
      model: live?.model ?? null,
    }
  })
}

// A new destination for the provider in use (another key, another address, or the environment's in place of
// the web's) sends text where the warning did not say: meaning search goes off, and the acceptance with it.
async function offForNewDestination(db: Db, ctx: Ctx, p: string, now: Date): Promise<void> {
  const s = await meaningSettings(db)
  if (!s.enabled || s.provider !== p) return
  await db.query(
    `UPDATE meaning_settings SET enabled = false, accepted_by = NULL, accepted_at = NULL, changed_at = $1,
            off_reason = $2 WHERE id = 1`,
    [
      now,
      `Turned off: the key or address of ${p} changed in the administration. Accept the warning again to turn it on.`,
    ],
  )
  await audit(db, {
    at: now,
    actorId: ctx.who.accountId,
    credentialId: ctx.who.credential.id,
    action: 'meaning.disable',
    outcome: 'ok',
    detail: `${p}: its key or address changed; the warning must be accepted again`,
  })
}

async function offReason(db: Db): Promise<string | null> {
  const r = await db.one<{ off_reason: string | null }>(
    'SELECT off_reason FROM meaning_settings WHERE id = 1',
  )
  return r?.off_reason ?? null
}

export async function getMeaning(ctx: Ctx) {
  adminInWeb(ctx)
  const s = await meaningSettings(ctx.db)
  return {
    ...s,
    available: Object.keys(ctx.meaning ?? {}),
    providers: await providerViews(ctx),
    // Why it went off by itself (a new destination), until it is turned on again.
    offReason: s.enabled ? null : await offReason(ctx.db),
    warning: WARNING,
    progress: s.enabled ? await meaningProgress(ctx.db, s) : null,
  }
}

function providerOf(name: string): ProviderName {
  const p = PROVIDERS.find((x) => x.name === name)
  if (!p) throw notFound('meaning provider')
  return p.name
}

// The settings of meaning changed, and what the screen shows of them, in one transaction. The providers in use follow
// only once it is saved, with what it read, so no text goes where the settings do not say yet (closing security pass).
async function changed(ctx: Ctx, change: (db: Db) => Promise<void>) {
  const live = ctx.meaning ?? {}
  const secret = ctx.mail?.secret
  try {
    const { next, shown } = await ctx.db.tx(async (db) => {
      await asAdmin(db, ctx.who)
      await lockSettings(db)
      await change(db)
      const next = await storedProviders(db, live, secret)
      await checkDestination(db, next, secret)
      return { next, shown: await getMeaning({ ...ctx, db, meaning: next }) }
    })
    follow(live, next)
    return shown
  } catch (err) {
    // The connection may have gone right after it was saved: what is stored says.
    if (!(err instanceof AppError)) await afterwards(() => applyStored(ctx.db, live, secret))
    throw err
  }
}

// Where texts may go right now: meaning search is on, and its provider in use sends where the warning was accepted for.
// Asked right before every send, so nothing that happened meanwhile sends them anywhere else.
async function accepted(
  db: Db,
  live: Providers,
  secret: string | undefined,
): Promise<{ provider: Provider } | 'off' | 'elsewhere'> {
  const r = await db.one<{ enabled: boolean; provider: string; model: string; destination: string | null }>(
    'SELECT enabled, provider, model, destination FROM meaning_settings WHERE id = 1',
  )
  if (!r?.enabled) return 'off'
  const provider = live[r.provider]
  if (!provider || provider.model !== r.model) return 'elsewhere'
  try {
    return destinationOf(provider, secret) === r.destination ? { provider } : 'elsewhere'
  } catch {
    // Without the installation secret nobody can say it is the one accepted.
    return 'elsewhere'
  }
}

// The key of a paid provider, or the address of a local one, set from the web. The key is sealed with the
// installation secret and never given back; the audit says it was set, never what it is.
export async function setProvider(ctx: Ctx, name: string, input: { key?: unknown; url?: unknown }) {
  adminInWeb(ctx)
  const p = providerOf(name)
  const now = ctx.clock()
  let change: (db: Db) => Promise<void>
  if (p === 'openai') {
    const key = input.key
    if (typeof key !== 'string' || key.length < 20 || key.length > 300 || /\s/.test(key)) {
      throw invalid(
        '"key" is the API key of the provider, as it gave it.',
        'Paste the whole key, without spaces.',
      )
    }
    const sealed = seal(ctx.mail?.secret, key, 'meaning.openai')
    change = async (db) => {
      await offForNewDestination(db, ctx, p, now)
      await db.query('UPDATE meaning_settings SET openai_key = $1, openai_key_last4 = $2 WHERE id = 1', [
        sealed,
        key.slice(-4),
      ])
      await audit(db, {
        at: now,
        actorId: ctx.who.accountId,
        credentialId: ctx.who.credential.id,
        action: 'meaning.provider',
        outcome: 'ok',
        detail: `${p}: key set`,
      })
    }
  } else {
    const url = typeof input.url === 'string' ? input.url.trim().replace(/\/+$/, '') : ''
    let u: URL | null = null
    try {
      u = new URL(url)
    } catch {
      u = null
    }
    if (
      !u ||
      (u.protocol !== 'http:' && u.protocol !== 'https:') ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      url.length > 300
    ) {
      throw invalid(
        '"url" is the address of the provider, such as http://localhost:11434.',
        'Give a plain http or https address.',
      )
    }
    change = async (db) => {
      const was = (await stored(db)).ollamaUrl
      if (was !== url) await offForNewDestination(db, ctx, p, now)
      await db.query('UPDATE meaning_settings SET ollama_url = $1 WHERE id = 1', [url])
      await audit(db, {
        at: now,
        actorId: ctx.who.accountId,
        credentialId: ctx.who.credential.id,
        action: 'meaning.provider',
        outcome: 'ok',
        detail: `${p}: address set to ${url}`,
      })
    }
  }
  return changed(ctx, change)
}

// Removing what was set from the web brings back what the environment has, if anything. The provider in use
// cannot lose its key while meaning search is on: turning it off comes first, so it is never on and silent.
export async function removeProvider(ctx: Ctx, name: string) {
  adminInWeb(ctx)
  const p = providerOf(name)
  const now = ctx.clock()
  return changed(ctx, async (db) => {
    const s = await meaningSettings(db)
    if (s.enabled && s.provider === p && !environmentOf(ctx.meaning ?? {})[p]) {
      throw new AppError(
        409,
        'provider_in_use',
        `Meaning search is on with ${p}: without its ${p === 'openai' ? 'key' : 'address'} it would stop.`,
        'Turn meaning search off first, or set a new one in its place.',
      )
    }
    // The environment's provider takes its place: another destination.
    await offForNewDestination(db, ctx, p, now)
    await db.query(
      p === 'openai'
        ? 'UPDATE meaning_settings SET openai_key = NULL, openai_key_last4 = NULL WHERE id = 1'
        : 'UPDATE meaning_settings SET ollama_url = NULL WHERE id = 1',
    )
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'meaning.provider',
      outcome: 'ok',
      detail: `${p}: removed`,
    })
  })
}

// Turning it on, or changing provider, needs the warning accepted in the same request (CA7). A new
// provider or model processes everything again: the vectors of the old one go.
export async function enableMeaning(ctx: Ctx, input: { provider: string; accept: boolean }) {
  adminInWeb(ctx)
  const named = (from: Providers): Provider => {
    const p = from[input.provider]
    if (p) return p
    const names = Object.keys(from)
    throw invalid(
      `The provider "${input.provider}" is not configured in this installation.`,
      names.length
        ? `Use one of: ${names.join(', ')}.`
        : 'Set a key or address in Admin › Meaning search (or RSC_BRAIN_OPENAI_KEY or RSC_BRAIN_OLLAMA_URL for the server), then try again.',
    )
  }
  named(ctx.meaning ?? {})
  if (input.accept !== true) {
    const err = invalid(
      'Meaning search stays off until the warning is accepted.',
      'Read the warning and send "accept": true.',
    )
    err.current = { warning: WARNING }
    throw err
  }
  const now = ctx.clock()
  return changed(ctx, async (db) => {
    // The one the settings say, which is what the screen shows, whatever is in use at this moment.
    const p = named(await storedProviders(db, ctx.meaning ?? {}, ctx.mail?.secret))
    await db.query(
      `UPDATE meaning_settings SET enabled = true, provider = $1, model = $2, accepted_by = $3,
              accepted_at = $4, changed_at = $4, destination = $5, off_reason = NULL WHERE id = 1`,
      // Where the text goes, as accepted: checked again whenever the providers change or the server starts.
      [p.name, p.model, ctx.who.accountId, now, destinationOf(p, ctx.mail?.secret)],
    )
    await db.query('DELETE FROM meaning_vectors WHERE provider <> $1 OR model <> $2', [p.name, p.model])
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'meaning.enable',
      brainId: null,
      outcome: 'ok',
      detail: `${p.name} (${p.model}); warning accepted`,
    })
  })
}

export async function disableMeaning(ctx: Ctx) {
  adminInWeb(ctx)
  const now = ctx.clock()
  return changed(ctx, async (db) => {
    await db.query(
      'UPDATE meaning_settings SET enabled = false, changed_at = $1, off_reason = NULL WHERE id = 1',
      [now],
    )
    await audit(db, {
      at: now,
      actorId: ctx.who.accountId,
      credentialId: ctx.who.credential.id,
      action: 'meaning.disable',
      brainId: null,
      outcome: 'ok',
    })
  })
}

// One lock per brain between storing vectors and what makes them wrong: excluding the brain, purging
// in it. Storing takes it shared; those take it exclusive, so a vector computed from text that is
// being purged, or for a brain being excluded, is never stored after the fact.
export async function lockMeaning(db: Db, brainId: string, shared = false): Promise<void> {
  await db.query(
    `SELECT ${shared ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock'}(hashtext($1))`,
    [`meaning:${brainId}`],
  )
}

// Whether the brain of a text is still there, and goes on so until this transaction ends: one that is being deleted is
// waited for. Without it, writing what is of a deleted brain is an error, and what is of the others is left unwritten.
const stays = async (tx: Db, r: Row): Promise<boolean> =>
  Boolean(await tx.one('SELECT 1 FROM brains WHERE id = $1 FOR KEY SHARE', [r.brain_id]))

// Stores the vectors of a text, all at once, if, under the brain's lock, its source still says the same and may be sent.
async function store(
  db: Db,
  r: Row,
  vecs: (number[] | null)[],
  p: { name: string; model: string },
  now: Date,
) {
  await db.tx(async (tx) => {
    await lockMeaning(tx, String(r.brain_id), true)
    if (!(await stays(tx, r))) return
    const still = await tx.one(
      `SELECT 1 FROM (${EMBEDDABLE}) x
        WHERE x.kind = $1 AND x.id = $2 AND md5(x.text) = $3
          AND NOT EXISTS (SELECT 1 FROM wiki_settings ws WHERE ws.brain_id = x.brain_id AND ws.meaning_excluded)`,
      [r.kind, r.id, r.hash],
    )
    if (!still) return
    // One the provider refused has none; the others say how many there are.
    const made = vecs.flatMap((vec, piece) => (vec ? [{ piece, vec }] : []))
    await tx.query(
      'DELETE FROM meaning_vectors WHERE kind = $1 AND target_id = $2 AND piece <> ALL($3::int[])',
      [r.kind, r.id, made.map((x) => x.piece)],
    )
    for (const { piece, vec } of made)
      await tx.query(
        `INSERT INTO meaning_vectors (kind, target_id, piece, pieces, brain_id, provider, model, text_hash, vec, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (kind, target_id, piece) DO UPDATE
           SET pieces = EXCLUDED.pieces, provider = EXCLUDED.provider, model = EXCLUDED.model,
               text_hash = EXCLUDED.text_hash, vec = EXCLUDED.vec, updated_at = EXCLUDED.updated_at`,
        [r.kind, r.id, piece, vecs.length, r.brain_id, p.name, p.model, r.hash, vec, now],
      )
    await tx.query('DELETE FROM meaning_failures WHERE kind = $1 AND target_id = $2', [r.kind, r.id])
  })
}

type Sent = { r: Row; texts: string[]; vecs: (number[] | null)[]; gone: boolean }
type Piece = { of: Sent; n: number }

async function failed(db: Db, r: Row, now: Date) {
  await db.tx(async (tx) => {
    if (!(await stays(tx, r))) return
    await tx.query(
      `INSERT INTO meaning_failures (kind, target_id, brain_id, attempts, at)
     SELECT $1, $2, $3, 1, $4
      WHERE EXISTS (SELECT 1 FROM (${EMBEDDABLE}) x WHERE x.kind = $1 AND x.id = $2)
     ON CONFLICT (kind, target_id) DO UPDATE SET attempts = meaning_failures.attempts + 1, at = $4`,
      [r.kind, r.id, r.brain_id, now],
    )
  })
}

// Whether what failed may be what was sent, and not the provider being busy, down, or without the right key. One that takes
// too long may do with less; alone, and round after round, it is that text.
function mayBeTheText(err: unknown, pieces: number, attempts: number): boolean {
  if (err instanceof ProviderError) return [400, 413, 422, 500].includes(err.status)
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
    return pieces > 1 || attempts >= 3
  // What fetch gives when nobody answers.
  return !(err instanceof TypeError)
}

const isTheText = (err: unknown): boolean =>
  err instanceof ProviderError && [400, 413, 422].includes(err.status)

// After how many failures one behind another it is asked whether the provider still answers.
const IN_A_ROW = 12

// Sends these pieces in halves, until what the provider refuses is alone: the rest goes with few requests.
async function inHalves(
  all: Piece[],
  some: Piece[],
  embed: (some: Piece[]) => Promise<boolean>,
  attempts: number,
) {
  let row = 0
  const go = async (part: Piece[]): Promise<boolean> => {
    try {
      const ok = await embed(part)
      row = 0
      return ok
    } catch (err) {
      if (!mayBeTheText(err, part.length, attempts)) throw err
      row += 1
      if (row === IN_A_ROW) {
        // One that went before or, when none did, the last one: what is refused may be all at the beginning.
        if (!(await embed([all.find((x) => x.of.vecs[x.n]) ?? (all.at(-1) as Piece)]))) return false
        row = 0
      }
    }
    if (part.length === 1) return true
    const half = Math.ceil(part.length / 2)
    return (await go(part.slice(0, half))) && (await go(part.slice(half)))
  }
  return go(some)
}

// What has no vector is asked for once more, alone, before it is left without one for good: the provider may have failed for a
// moment. And the last thing that goes is one that went before: a provider that is down refuses nothing.
// When its answer does not say that it was the text, that happens in two rounds before it is believed.
async function refusedForSure(
  all: Piece[],
  embed: (some: Piece[]) => Promise<boolean>,
  attempts: number,
): Promise<boolean> {
  let last: unknown
  for (const x of all.filter((x) => !x.of.gone && !x.of.vecs[x.n])) {
    try {
      if (!(await embed([x]))) return false
    } catch (err) {
      if (!mayBeTheText(err, 1, attempts) || (attempts < 3 && !isTheText(err))) throw err
      last = err
    }
  }
  if (last === undefined) return true
  const good = all.find((x) => x.of.vecs[x.n])
  if (!good) throw last
  return embed([good])
}

// Processes up to one batch of what has no current vector. Whether a brain is excluded is checked right
// before sending and again, under the brain's lock, when storing (CA8). A batch that fails counts one
// attempt for each of its texts and is tried again later: what failed before goes last, and alone, so
// a text the provider always refuses never blocks the rest.
export async function embedPending(
  db: Db,
  providers: Providers,
  now: Date,
  secret?: string,
  batch = BATCH,
): Promise<number> {
  // The settings first, also with nothing waiting: a provider that is missing here, or is not the one they say, is read
  // again, and the next run goes on from there. Otherwise search stays unavailable until a restart.
  const start = await accepted(db, providers, secret)
  if (start === 'elsewhere') await applyStored(db, providers, secret)
  if (typeof start === 'string') return 0
  const p = start.provider
  let rows = await db.query<Row>(
    `SELECT x.kind, x.id, x.brain_id, x.title, x.summary, x.body, md5(x.text) AS hash, coalesce(f.attempts, 0) AS attempts
       FROM (${EMBEDDABLE}) x
       LEFT JOIN meaning_failures f ON f.kind = x.kind AND f.target_id = x.id
      WHERE ${NOT_EXCLUDED}
        AND NOT ${DONE}
      ORDER BY coalesce(f.attempts, 0), x.kind, x.id LIMIT $3`,
    [p.name, p.model, batch],
  )
  if (rows.length === 0) return 0
  // After an outage everything pending failed once, and goes in full batches again. What failed twice
  // goes alone, so the text the provider refuses is found and the rest moves on.
  if (Number(rows[0]?.attempts) > 1) rows = rows.slice(0, 1)
  // As many texts as go in one batch of pieces; a very long one, alone, in several.
  const send: Sent[] = []
  let pieces = 0
  for (const r of rows) {
    const texts = sentOf({
      title: String(r.title),
      summary: r.summary == null ? null : String(r.summary),
      body: String(r.body),
    })
    if (send.length > 0 && pieces + texts.length > batch) break
    send.push({ r, texts, vecs: texts.map(() => null), gone: false })
    pieces += texts.length
  }
  if (send.length === 0) return 0
  // Right before every request, and not only the first: the text of a long one goes in several, and meanwhile its brain may
  // have been excluded, or the text changed or purged. What is sent cannot be taken back. A text that is no longer the same
  // is left, and the others go on. False when nothing may go there any more.
  const may = async () => {
    const still = await db.query<{ kind: string; id: string }>(
      `SELECT x.kind, x.id FROM (${EMBEDDABLE}) x JOIN unnest($1::text[], $2::text[], $3::text[]) AS s(kind, id, hash)
          ON x.kind = s.kind AND x.id = s.id AND md5(x.text) = s.hash
        WHERE x.id = ANY($2::text[]) AND ${NOT_EXCLUDED}`,
      [send.map((x) => x.r.kind), send.map((x) => x.r.id), send.map((x) => x.r.hash)],
    )
    const same = new Set(still.map((x) => `${x.kind}:${x.id}`))
    for (const x of send) if (!same.has(`${x.r.kind}:${x.r.id}`)) x.gone = true
    // The last thing asked: where it goes may have changed while the rest was.
    const to = await accepted(db, providers, secret)
    return typeof to !== 'string' && to.provider === p
  }
  // Sends these pieces, those that still may be sent, and keeps their vectors.
  const embed = async (some: Piece[]): Promise<boolean> => {
    if (!(await may())) return false
    const go = some.filter((x) => !x.of.gone)
    if (go.length === 0) return true
    const got = await p.embed(
      go.map((x) => (x.of.texts[x.n] as string).slice(0, SEND_CHARS)),
      { signal: AbortSignal.timeout(30_000) },
    )
    if (got.length !== go.length) throw new Error('The meaning provider gave an unexpected answer.')
    for (const [i, x] of go.entries()) x.of.vecs[x.n] = got[i] as number[]
    return true
  }
  const all = send.flatMap((of) => of.texts.map((_, n) => ({ of, n })))
  try {
    for (let i = 0; i < all.length; i += batch) {
      // What failed twice, when it is long, goes without what the provider refuses of it.
      const some = all.slice(i, i + batch)
      if (
        !(Number(rows[0]?.attempts) > 1 && all.length > 1
          ? await inHalves(all, some, embed, Number(rows[0]?.attempts))
          : await embed(some))
      )
        return 0
    }
    if (!(await refusedForSure(all, embed, Number(rows[0]?.attempts)))) return 0
  } catch (err) {
    for (const { r } of send) await failed(db, r, now)
    throw err
  }
  // One that changed meanwhile goes after the others too: who keeps changing it does not keep them waiting.
  for (const x of send)
    if (x.gone) await failed(db, x.r, now)
    else await store(db, x.r, x.vecs, p, now)
  // When only what had failed before is left, and it changed again, the next round is soon enough.
  return send.some((x) => !x.gone) || Number(rows[0]?.attempts) === 0 ? send.length : 0
}

// One run of the server's worker: batches while there is work, at most `max` of them. A failure ends the
// run; the next run tries again.
export async function embedRound(
  db: Db,
  providers: Providers,
  clock: () => Date,
  secret?: string,
  max = 20,
): Promise<number> {
  let n = 0
  for (let i = 0; i < max; i++) {
    let k: number
    try {
      k = await embedPending(db, providers, clock(), secret)
    } catch {
      break
    }
    if (k === 0) break
    n += k
  }
  return n
}

// What is close, the closest first: how much its closest piece is, and which one that is.
export type Close = { ids: string[]; sims: number[]; pieces: number[] }
export const NOTHING_CLOSE: Close = { ids: [], sims: [], pieces: [] }

export type MeaningMatches = {
  status: 'off' | 'on' | 'unavailable'
  entries: Close
  pages: Close
  // The vector of the text asked, when it was made (spec learning-memory B1: a saved entry keeps it at once).
  vector?: { provider: string; model: string; vec: number[] }
}

const none = (status: MeaningMatches['status']): MeaningMatches => ({
  status,
  entries: { ids: [], sims: [], pieces: [] },
  pages: { ids: [], sims: [], pieces: [] },
})

// How long the similarity scan may take before the search goes on by words only.
export const SCAN_TIMEOUT_MS = 2000
export const NEAR_LIMIT = 500

// The entries and pages closest in meaning to a search, in the given brains (not excluded ones), of the
// kinds asked for and alive. Nothing is sent when no brain asked takes part. Any failure or slowness of
// the provider or the scan answers "unavailable", never an error (CA5). `until` (Date.now()): when whoever asks for
// several texts stops waiting for all of them; nothing is sent after it.
export async function meaningMatches(
  ctx: Ctx,
  brainIds: string[],
  text: string,
  kinds: ('entry' | 'page')[],
  until?: number,
): Promise<MeaningMatches> {
  const s = await meaningSettings(ctx.db)
  if (!s.enabled || !s.provider || kinds.length === 0 || !text.trim()) return none('off')
  const taking = (
    await ctx.db.query<{ id: string }>(
      `SELECT b.id FROM brains b WHERE b.id = ANY($1)
          AND NOT EXISTS (SELECT 1 FROM wiki_settings ws WHERE ws.brain_id = b.id AND ws.meaning_excluded)`,
      [brainIds],
    )
  ).map((r) => r.id)
  if (taking.length === 0) return none('off')
  const to = await accepted(ctx.db, ctx.meaning ?? {}, ctx.mail?.secret)
  if (typeof to === 'string') return none(to === 'off' ? 'off' : 'unavailable')
  const p = to.provider
  const left = until === undefined ? QUERY_TIMEOUT_MS : until - Date.now()
  // A timer may end a moment before its time: what is left then is not worth a question.
  if (left < 20) return none('unavailable')
  let q: number[]
  try {
    const [v] = await p.embed([text.slice(0, SEND_CHARS)], { signal: AbortSignal.timeout(left) })
    if (!v) return none('unavailable')
    q = v
  } catch {
    return none('unavailable')
  }
  // A vector whose text changed since (an edit, a purge) is not used: it speaks of the old text. Vectors are
  // normalised, so closeness is their inner product: pgvector's operator when it is installed (spec v0.6),
  // the sum of products otherwise.
  const { vector } = await searchFeatures(ctx.db)
  const scan = (closeness: string) =>
    ctx.db.tx(async (tx) => {
      await tx.query(`SET LOCAL statement_timeout = ${SCAN_TIMEOUT_MS}`)
      return tx.query<Row>(
        // A text is as close as its closest piece, and takes one place however many of them are close (CA-D11).
        `SELECT top.kind, top.target_id, top.best[1] AS sim, (-top.best[2])::int AS piece FROM (
           SELECT v.kind, v.target_id, v.text_hash, max(ARRAY[(${closeness})::double precision, -v.piece]) AS best
             FROM meaning_vectors v
            WHERE v.brain_id = ANY($1) AND v.provider = $2 AND v.model = $3 AND cardinality(v.vec) = $5
              AND v.kind = ANY($6)
              AND CASE v.kind
                    WHEN 'entry' THEN EXISTS (SELECT 1 FROM entries e WHERE e.id = v.target_id AND e.state <> 'purged')
                    ELSE EXISTS (SELECT 1 FROM pages pg WHERE pg.id = v.target_id AND pg.status <> 'retired')
                  END
            GROUP BY v.kind, v.target_id, v.text_hash
            ORDER BY best DESC, v.kind, v.target_id LIMIT ${NEAR_LIMIT}) top
          WHERE top.text_hash = CASE top.kind
            WHEN 'entry' THEN (SELECT md5(e.title || E'\\n' || e.content) FROM entries e WHERE e.id = top.target_id)
            ELSE (SELECT md5(p.title || E'\\n' || p.summary || E'\\n' || p.body) FROM pages p WHERE p.id = top.target_id)
          END
          ORDER BY top.best[1] DESC`,
        [taking, p.name, p.model, q, q.length, kinds],
      )
    })
  const SUM = '(SELECT sum(a * b) FROM unnest(v.vec, $4::real[]) AS t(a, b))'
  let rows: Row[]
  try {
    // pgvector refusing a stored vector, or failing any other way: closeness the other way (review of feat/v06).
    rows = vector
      ? await scan('(-(v.vec::vector <#> $4::real[]::vector))').catch(() => scan(SUM))
      : await scan(SUM)
  } catch {
    return none('unavailable')
  }
  const out: MeaningMatches = { ...none('on'), vector: { provider: p.name, model: p.model, vec: q } }
  for (const r of rows) {
    const sim = Number(r.sim)
    if (!(sim >= MIN_SIMILARITY)) continue
    const bucket = r.kind === 'entry' ? out.entries : out.pages
    bucket.ids.push(String(r.target_id))
    bucket.sims.push(sim)
    bucket.pieces.push(Number(r.piece))
  }
  return out
}
