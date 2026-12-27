// Saving to the journal (spec B1 «Entradas», «Temas», «Duplicados y reintentos», «Privacidad»).
// One transaction per save: redact, check the request key, resolve the session, then either revise
// the topic's entry, count a repetition, or insert a new entry; the receipt is stored with the
// request key so a retry gets the very same receipt.
import { createHash } from 'node:crypto'
import { can } from '../auth/can.ts'
import { actorOf, memberRole, roleIn } from '../auth/principal.ts'
import { conflict, invalid, notFound } from '../core/errors.ts'
import { newId } from '../core/ids.ts'
import type { Db, Row } from '../db/db.ts'
import { normalize, redact, redactAll } from '../privacy/redact.ts'
import { NAMED } from './accounts.ts'
import { clientNow } from './clients.ts'
import { declareAtClose, type ItemOutcome, snapshot } from './close.ts'
import { allow, brainWith, type Ctx, type InBrain, inBrain } from './context.ts'
import { emit } from './events.ts'
import { lockItems, purgedMeanwhile, recordFacts } from './evidence.ts'
import type { Work } from './keys.ts'
import { lapsesAt, renewedExpiry, vigentEntry } from './lapse.ts'
import { meaningMatches, QUERY_TIMEOUT_MS } from './meaning.ts'
import { NEAR_SIMILARITY, nearHash } from './near.ts'
import { dayText, noteWrite, ownSession, ownsSession, sessionFor, touch, writtenBy } from './sessions.ts'
import { acceptable, classifyDeclared, counted, NOT_SHOWN, refusedId } from './shown.ts'
import { refuseInSleep, sleepClosed, sleepEnded, sleepStateOf } from './sleep.ts'
import { keepClose } from './suspects.ts'
import { track } from './trail.ts'
import { pageNotFound } from './wiki/pages.ts'
import { inTurn, sharedTurn } from './wiki/turn.ts'

export const ENTRY_TYPES = [
  'decision',
  'learning',
  'attempt',
  'correction',
  'preference',
  'fact',
  'step',
  'summary',
  'note',
] as const
export type EntryType = (typeof ENTRY_TYPES)[number]

export const LIMITS = { title: 200, content: 32_000, tag: 40, tags: 20, ref: 500, refs: 20, appliesTo: 80 }
export const TOPIC = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/

export type EntryInput = {
  type: string
  title: string
  content: string
  topic?: string
  appliesTo?: string
  tags?: string[]
  refs?: string[]
  reviewAfter?: string
  expiresAt?: string
  sessionId?: string
  requestKey?: string
  // The entries and pages of the brain this session used (spec learning-memory C4): checked against what was shown.
  used?: string[]
}

// `meaning`: close in meaning (search by meaning on). It may say the same or the opposite: whoever saved looks at it.
export type Similar = { entryId: string; title: string; why: 'topic' | 'meaning' | 'words' }

export type Receipt = {
  entryId: string
  revision: number
  at: string
  deduplicated: boolean
  repeatCount: number
  redactions: number
  topicNote?: string
  similar: Similar[]
  // Each id declared used, and what became of it (spec learning-memory C4, CA-C12).
  used?: UsedOutcome[]
  // Absorbed by an entry that says the same, but for what near.ts passes over (spec learning-memory B1, R2): why, and
  // whether it counted as evidence.
  reason?: 'near-duplicate'
  evidence?: string
  // And when it lapses now that it was said again (null: it does not).
  lapsesAt?: string | null
  // Meaning search was on but its provider did not answer: nothing close in meaning was looked for.
  meaning?: 'unavailable'
}

// What meaning search said about a text before its save (spec learning-memory B1, plan §11.X H7): asked outside the
// transaction, on the redacted text, after the role was checked.
export type NearMeaning = {
  status: 'off' | 'on' | 'unavailable'
  candidates: { id: string; sim: number }[]
  vector?: { provider: string; model: string; vec: number[] }
}

export type UsedOutcome = { id: string; status: 'counted' | 'no_evidence' | 'rejected'; reason?: string }

function date(v: string | undefined, field: string): Date | null {
  if (v === undefined) return null
  const d = new Date(v)
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999)
    throw invalid(`"${field}" is not a date.`, 'Send an ISO date such as 2026-11-30.')
  return d
}

// The checks that say exactly what is wrong (spec B1 «Bordes y errores»).
export function validate(i: EntryInput): void {
  if (!(ENTRY_TYPES as readonly string[]).includes(i.type)) {
    throw invalid(`Unknown entry type "${redact(i.type).text}".`, `Use one of: ${ENTRY_TYPES.join(', ')}.`)
  }
  const title = i.title.trim()
  if (!title) throw invalid('An entry needs a title.', 'Give it a one-line title.')
  if (title.length > LIMITS.title) {
    throw invalid(`The title is longer than ${LIMITS.title} characters.`, 'Make it one short line.')
  }
  if (!i.content.trim())
    throw invalid('An entry needs content.', 'Say what, why, where and what you learned.')
  if (i.content.length > LIMITS.content) {
    throw invalid(
      `The content is longer than ${LIMITS.content} characters.`,
      'Split it into several entries, or save a reference to where the full text lives.',
    )
  }
  if (i.topic !== undefined && (!TOPIC.test(i.topic) || i.topic.length > 200)) {
    throw invalid(
      `"${i.topic}" is not a valid topic.`,
      `A topic is lowercase words with hyphens, levels split by "/", e.g. "style/intro-length". Suggested: "${suggestKey(i.topic)}".`,
    )
  }
  if ((i.tags?.length ?? 0) > LIMITS.tags || i.tags?.some((t) => !t.trim() || t.length > LIMITS.tag)) {
    throw invalid(
      `Up to ${LIMITS.tags} tags of up to ${LIMITS.tag} characters.`,
      'Remove or shorten some tags.',
    )
  }
  if ((i.refs?.length ?? 0) > LIMITS.refs || i.refs?.some((r) => !r.trim() || r.length > LIMITS.ref)) {
    throw invalid(
      `Up to ${LIMITS.refs} references of up to ${LIMITS.ref} characters.`,
      'Remove or shorten some.',
    )
  }
  if (i.appliesTo !== undefined && (!i.appliesTo.trim() || i.appliesTo.length > LIMITS.appliesTo)) {
    throw invalid(`"appliesTo" has 1 to ${LIMITS.appliesTo} characters.`, 'Name the agent, e.g. "narrator".')
  }
}

// A topic key from free text: lowercase, accents gone, words joined by hyphens.
export function suggestKey(text: string): string {
  const levels = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split('/')
    .map((l) =>
      l
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60),
    )
    .filter(Boolean)
  return levels.join('/') || 'note'
}

const STOP = new Set(
  'a an and are as at be by for from has have in is it its of on or that the this to was were will with de del el en es la las los para por que se un una y o al lo como mas pero sus le ya'.split(
    ' ',
  ),
)

// The significant words of a text.
export function significantWords(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)) {
    if (w.length >= 3 && !STOP.has(w)) out.add(w)
  }
  return out
}
// The first of them (for "similar entries" without meaning search).
export const words = (text: string): string[] => [...significantWords(text)].slice(0, 40)

// Up to five entries of the brain that may be about the same thing: the topic's own entry, then the ones close in
// meaning, closest first, then the ones sharing at least two significant words, most shared first. Only entries in
// force, of the brain the caller writes in.
async function similarTo(
  db: Db,
  brainId: string,
  exceptId: string,
  topic: string | null,
  text: string,
  meaning: string[],
  now: Date,
): Promise<Similar[]> {
  const out: Similar[] = []
  if (topic) {
    const t = await db.one<{ id: string; title: string }>(
      "SELECT id, title FROM entries WHERE brain_id = $1 AND topic = $2 AND state = 'active' AND id <> $3",
      [brainId, topic, exceptId],
    )
    if (t) out.push({ entryId: t.id, title: t.title, why: 'topic' })
  }
  if (meaning.length > 0)
    for (const r of await db.query<{ id: string; title: string }>(
      `SELECT e.id, e.title FROM entries e
        WHERE e.brain_id = $1 AND e.id = ANY($2::text[]) AND e.id <> $3 AND ${vigentEntry('e', '$4::timestamptz')}
        ORDER BY array_position($2::text[], e.id) LIMIT 5`,
      [brainId, meaning, exceptId, now],
    ))
      if (out.length < 5 && !out.some((s) => s.entryId === r.id))
        out.push({ entryId: r.id, title: r.title, why: 'meaning' })
  const ws = words(text)
  if (ws.length === 0) return out
  const rows = await db.query<{ id: string; title: string; shared: number }>(
    `SELECT e.id, e.title,
            (SELECT count(*) FROM unnest(tsvector_to_array(to_tsvector('simple', brain_unaccent(e.title || ' ' || e.content)))) l
              WHERE l = ANY($3::text[]))::int AS shared
       FROM entries e
      WHERE e.brain_id = $1 AND e.id <> $2 AND e.state = 'active'
        AND e.search @@ to_tsquery('simple', $4)
      ORDER BY shared DESC, e.created_at DESC
      LIMIT 20`,
    [brainId, exceptId, ws, ws.join(' | ')],
  )
  for (const r of rows) {
    if (out.length >= 5) break
    if (r.shared >= 2 && !out.some((s) => s.entryId === r.id))
      out.push({ entryId: r.id, title: r.title, why: 'words' })
  }
  return out
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

// The same receipt, field for field and in the same order, whether fresh or replayed.
function canonical(r: Receipt): Receipt {
  const out: Receipt = {
    entryId: r.entryId,
    revision: r.revision,
    at: r.at,
    deduplicated: r.deduplicated,
    repeatCount: r.repeatCount,
    redactions: r.redactions,
    similar: r.similar.map((s) => ({ entryId: s.entryId, title: s.title, why: s.why })),
  }
  if (r.topicNote) out.topicNote = r.topicNote
  if (r.used)
    out.used = r.used.map((u) => ({ id: u.id, status: u.status, ...(u.reason ? { reason: u.reason } : {}) }))
  if (r.reason) out.reason = r.reason
  if (r.evidence) out.evidence = r.evidence
  if (r.lapsesAt !== undefined) out.lapsesAt = r.lapsesAt
  if (r.meaning) out.meaning = r.meaning
  return out
}

type Prepared = {
  type: EntryType
  title: string
  content: string
  topic: string | null
  appliesTo: string | null
  tags: string[]
  refs: string[]
  reviewAfter: Date | null
  expiresAt: Date | null
  redactions: number
}

// Redaction marks can make a text longer; what is stored must still fit every limit.
export function fitsOnceRedacted(f: Record<string, unknown>): void {
  const tooLong =
    (f.title as string).length > LIMITS.title ||
    (f.content as string).length > LIMITS.content ||
    ((f.appliesTo as string | null) ?? '').length > LIMITS.appliesTo ||
    (f.tags as string[]).some((t) => t.length > LIMITS.tag) ||
    (f.refs as string[]).some((t) => t.length > LIMITS.ref)
  if (tooLong) {
    throw invalid(
      'Once secrets are replaced by their marks, the text is longer than the limit.',
      'Shorten the text, or remove the secrets yourself.',
    )
  }
}

function prepare(i: EntryInput): Prepared {
  validate(i)
  const r = redactAll({
    title: i.title.trim(),
    content: i.content,
    appliesTo: i.appliesTo?.trim() ?? null,
    tags: (i.tags ?? []).map((t) => t.trim()),
    refs: (i.refs ?? []).map((t) => t.trim()),
  })
  fitsOnceRedacted(r.fields)
  return {
    type: i.type as EntryType,
    title: r.fields.title as string,
    content: r.fields.content as string,
    topic: i.topic ?? null,
    appliesTo: (r.fields.appliesTo as string | null) ?? null,
    tags: r.fields.tags as string[],
    refs: r.fields.refs as string[],
    reviewAfter: date(i.reviewAfter, 'reviewAfter'),
    expiresAt: date(i.expiresAt, 'expiresAt'),
    redactions: r.redactions,
  }
}

type Writer = { onBehalfId: string | null }

// An agent's own writing: a short key "on behalf of" a person signs it for that person (spec B4 CA20, «RSC
// Factory (run r_x, step 3) on behalf of Eric»); any other key speaks for nobody else.
const agentWriter = (ctx: Ctx): Writer => ({ onBehalfId: ctx.who.credential.onBehalfId ?? null })

// The job a key works for, stamped on what it writes. A step is only almost the same as another of its own job.
const stampedRefOf = (who: Ctx['who']): string | null =>
  who.credential.kind === 'short' ? who.credential.ref : null

// Everything some saves and a declaration may lock, before the first of them: the locks every save of those texts takes
// (they are taken again by write(), which is allowed), and then the items — what is declared, the entry of a topic, what
// a text may be almost the same as — all together (lockItems). Answers the items that are there.
async function lockAll(
  db: Db,
  who: Ctx['who'],
  brainId: string,
  saves: Prepared[],
  items: string[],
): Promise<Set<string>> {
  const texts = saves
    .filter((p) => p.topic || (p.type !== 'summary' && p.type !== 'correction'))
    .map((p) => ({ p, hash: nearHash(p.title, p.content) }))
  const names = texts.map(({ p, hash }) =>
    p.topic ? `topic:${brainId}:${p.topic}` : `near:${brainId}:${p.type}:${hash}`,
  )
  for (const name of [...new Set(names)].sort())
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [name])
  const ids = new Set(items)
  for (const { p, hash } of texts) {
    for (const r of await db.query<{ id: string }>(
      `SELECT id FROM entries WHERE brain_id = $1 AND state = 'active'
          AND ((topic IS NOT NULL AND topic = $2) OR (topic IS NULL AND type = $3 AND near_hash = $4
                AND (type <> 'step' OR stamped_ref IS NOT DISTINCT FROM $5)))`,
      [brainId, p.topic, p.type, hash, stampedRefOf(who)],
    ))
      ids.add(r.id)
  }
  return lockItems(db, brainId, ids)
}

// The heart of saving, shared by agents (`saveEntry`) and by the correction relay.
const requestHashOf = (
  brainId: string,
  p: Prepared,
  w: Writer,
  o: { sessionId?: string; used?: string[]; left?: string },
) =>
  sha(
    JSON.stringify([
      brainId,
      p,
      w.onBehalfId,
      o.sessionId ?? null,
      ...(o.used === undefined ? [] : [o.used]),
      ...(o.left === undefined ? [] : [{ left: o.left }]),
    ]),
  )
const keyReused = () =>
  conflict(
    'request_key_reused',
    'This request key was already used for a different request.',
    'Use a new request key for a new entry; reuse a key only to retry the very same request.',
  )

async function write(
  ctx: Ctx,
  db: Db,
  brainId: string,
  p: Prepared,
  w: Writer,
  // `alike`: whether its receipt names the entries that share words with it.
  // `left`: what a Sleep leaves for a person, said in the same request.
  o: {
    sessionId?: string
    requestKey?: string
    used?: string[]
    near?: NearMeaning
    alike?: boolean
    left?: string
  },
): Promise<Receipt> {
  const c = { ...ctx, db }
  const now = ctx.clock()
  const who = ctx.who
  let requestHash: string | null = null
  let keyHash: string | null = null
  if (o.requestKey !== undefined) {
    if (!o.requestKey.trim() || o.requestKey.length > 200) {
      throw invalid(
        'A request key has 1 to 200 characters.',
        'Use a fresh random id per request, e.g. a UUID.',
      )
    }
    // Same key, same redacted request: the same receipt. Two retries racing are serialised here.
    // What it used is part of it only when it says so: a request 0.10.0 kept is the same one after the update.
    requestHash = requestHashOf(brainId, p, w, o)
    // Only the key's hash is kept: a client could use anything, even a secret, as its key.
    keyHash = sha(o.requestKey)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${who.credential.id}:${keyHash}`,
    ])
    const seen = await db.one<{ request_hash: string; receipt: Receipt }>(
      'SELECT request_hash, receipt FROM request_keys WHERE credential_id = $1 AND key = $2',
      [who.credential.id, keyHash],
    )
    if (seen) {
      if (seen.request_hash === requestHash) return canonical(seen.receipt)
      throw keyReused()
    }
  }
  const sessionId = await sessionFor(db, c, brainId, o.sessionId)
  // The client writing, named now: it stays with the entry whatever uses this key later.
  const client = await clientNow(db, who)
  const stampedRef = stampedRefOf(who)
  const normHash = sha(normalize(`${p.title}\n${p.content}`))
  // The normalised key of «almost the same», on the redacted text (spec learning-memory B1, CA-B13).
  const near = nearHash(p.title, p.content)
  const by = {
    authorId: who.accountId,
    credentialId: who.credential.id,
    onBehalfId: w.onBehalfId,
    stampedRef,
  }
  let receipt: Receipt
  let topicNote: string | undefined
  let absorbed = false

  // A declaration locks other items (spec learning-memory C4). Every row this write may lock — what it declares, its
  // topic's entry, what it may be almost the same as — is locked first, all together, in the order of their ids, so two
  // saves that declare each other's entries cannot wait on each other (review round 1, E7).
  if (o.used?.length) await lockAll(db, who, brainId, [p], o.used)
  const existingTopic = p.topic
    ? await (async () => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `topic:${brainId}:${p.topic}`,
        ])
        return db.one(
          "SELECT * FROM entries WHERE brain_id = $1 AND topic = $2 AND state = 'active' FOR UPDATE",
          [brainId, p.topic],
        )
      })()
    : undefined

  if (existingTopic) {
    // An expiry date takes what the topic had out of sight: the same as forgetting it (curation.ts).
    if (p.expiresAt) await refuseInSleep(c, brainId, 'set when an entry expires', o.sessionId)
    const revision = Number(existingTopic.revision) + 1
    // Who may not change its dates (as in scheduleEntry) revises the text and leaves each date as it is, unless it has
    // passed: the new text would be saved lapsed, and nobody would find it, or waiting for the review it just had.
    const role = await roleIn(db, who, brainId)
    const isOwner = existingTopic.author_id === who.accountId
    const dates = can(actorOf(who), 'entry.edit', { role, isOwner }).ok
    const kept = await db.one<{ lapses: Date | null }>(
      `UPDATE entries e SET type = $2, title = $3, content = $4, applies_to = $5, tags = $6, refs = $7,
              compiled = compiled AND norm_hash IS NOT DISTINCT FROM $9,
              revision = $8, norm_hash = $9,
              review_after = CASE WHEN $19 OR review_after <= $12 THEN $10::timestamptz ELSE review_after END,
              expires_at = CASE WHEN $19 OR expires_at <= $12 THEN $11::timestamptz ELSE expires_at END,
              updated_at = $12, lapse_from = $12,
              session_id = $13, credential_id = $14, on_behalf_id = $15, stamped_ref = $16, client = $17,
              near_hash = $18
        WHERE id = $1 RETURNING ${lapsesAt('e')} AS lapses`,
      [
        existingTopic.id,
        p.type,
        p.title,
        p.content,
        p.appliesTo,
        p.tags,
        p.refs,
        revision,
        normHash,
        p.reviewAfter,
        p.expiresAt,
        now,
        sessionId,
        who.credential.id,
        w.onBehalfId,
        stampedRef,
        client,
        near,
        dates,
      ],
    )
    await revisionRow(db, String(existingTopic.id), revision, p, by, now, sessionId)
    await emit(db, c, { brainId, kind: 'entry.revised', targetId: String(existingTopic.id), label: p.title })
    receipt = {
      entryId: String(existingTopic.id),
      revision,
      at: now.toISOString(),
      deduplicated: false,
      repeatCount: Number(existingTopic.repeat_count),
      redactions: p.redactions,
      similar: [],
      lapsesAt: iso(kept?.lapses),
    }
  } else {
    // Almost the same (spec learning-memory B1): an active entry of the same type, of any author and any day, equal once
    // normalised (near.ts). What is only close in meaning is saved, and named in the receipt: it may be the opposite.
    // Never a summary, a correction or an entry with a topic (the topic makes a revision). A step only within its own
    // job (H6). The lock makes two identical saves at once one entry and one repetition.
    // A date by hand is of its author and of the curators (as in scheduleEntry): an entry that has one, or that this save
    // would give one, takes in only what they save.
    let dup: Row | undefined
    if (!p.topic && p.type !== 'summary' && p.type !== 'correction') {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `near:${brainId}:${p.type}:${near}`,
      ])
      const role = await roleIn(db, who, brainId)
      const may = (isOwner: boolean) => can(actorOf(who), 'entry.edit', { role, isOwner }).ok
      dup = await db.one(
        `SELECT e.id, e.revision FROM entries e
          WHERE e.brain_id = $1 AND e.type = $2 AND e.topic IS NULL AND ${vigentEntry('e', '$3::timestamptz')}
            AND (e.type <> 'step' OR e.stamped_ref IS NOT DISTINCT FROM $4) AND e.near_hash = $5
            AND (CASE WHEN e.author_id = $6 THEN $7::boolean ELSE $8::boolean END OR
                 (e.expires_at IS NULL AND ${renewedExpiry('e', '$3::timestamptz', '$9::timestamptz')} IS NULL))
          ORDER BY e.created_at, e.id LIMIT 1 FOR NO KEY UPDATE`,
        [brainId, p.type, now, stampedRef, near, who.accountId, may(true), may(false), p.expiresAt],
      )
    }
    if (dup) {
      const row = await db.one<{ repeat_count: number; lapses: Date | null }>(
        // It starts its days again, as what was just saved would (spec learning-memory B2).
        `UPDATE entries e SET repeat_count = repeat_count + 1, updated_at = $2, lapse_from = greatest(lapse_from, $2),
                expires_at = ${renewedExpiry('e', '$2::timestamptz', '$3::timestamptz')}
          WHERE id = $1 RETURNING repeat_count, ${lapsesAt('e')} AS lapses`,
        [dup.id, now, p.expiresAt],
      )
      await emit(db, c, { brainId, kind: 'entry.repeated', targetId: String(dup.id), label: p.title })
      // The entry that was there is reinforced: +1 for, once per account, item and day, never by the key that wrote it.
      const ses = (await db.one('SELECT id, evidence_key, work FROM sessions WHERE id = $1', [
        sessionId,
      ])) as Row
      const [fact] = await recordFacts(db, c, [
        {
          brainId,
          kind: 'entry',
          itemId: String(dup.id),
          fact: 'reinforced',
          session: { id: String(ses.id), evidenceKey: String(ses.evidence_key), work: ses.work as Work },
          cause: `reinforce:${dup.id}:${ses.evidence_key}:${row?.repeat_count}`,
        },
      ])
      // The session repeated it, so it used it: not «unused» at its close, «used» in its snapshot (review round 2, G6).
      await db.query(
        `INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ($1, $2, 'reinforced', $3, $4)
         ON CONFLICT DO NOTHING`,
        [ses.evidence_key, dup.id, brainId, now],
      )
      absorbed = true
      receipt = {
        entryId: String(dup.id),
        revision: Number(dup.revision),
        at: now.toISOString(),
        deduplicated: true,
        repeatCount: Number(row?.repeat_count),
        redactions: p.redactions,
        similar: [],
        reason: 'near-duplicate',
        evidence: fact?.status === 'counted' ? 'counted' : `not counted: ${fact?.reason ?? 'unknown'}`,
        lapsesAt: iso(row?.lapses),
      }
    } else {
      if (p.topic) {
        const gone = await db.one(
          "SELECT 1 FROM entries WHERE brain_id = $1 AND topic = $2 AND state <> 'active' LIMIT 1",
          [brainId, p.topic],
        )
        if (gone) topicNote = 'the previous entry for this topic was forgotten; a new one was created'
      }
      const id = newId('ent')
      await db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, applies_to, tags, refs, author_id,
           credential_id, on_behalf_id, stamped_ref, norm_hash, review_after, expires_at, created_at, updated_at, client,
           lapse_from, near_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18,$19,$18,$20)`,
        [
          id,
          brainId,
          sessionId,
          p.type,
          p.topic,
          p.title,
          p.content,
          p.appliesTo,
          p.tags,
          p.refs,
          who.accountId,
          who.credential.id,
          w.onBehalfId,
          stampedRef,
          normHash,
          p.reviewAfter,
          p.expiresAt,
          now,
          client,
          near,
        ],
      )
      await revisionRow(db, id, 1, p, by, now, sessionId)
      // Its vector now, when meaning search made one, so the next paraphrase finds it without waiting for the worker.
      if (o.near?.vector)
        await db.query(
          `INSERT INTO meaning_vectors (kind, target_id, brain_id, provider, model, text_hash, vec, updated_at)
           VALUES ('entry', $1, $2, $3, $4, md5($5 || E'\\n' || $6), $7, $8) ON CONFLICT (kind, target_id, piece) DO NOTHING`,
          [
            id,
            brainId,
            o.near.vector.provider,
            o.near.vector.model,
            p.title,
            p.content,
            o.near.vector.vec,
            now,
          ],
        )
      // Those close to it in meaning, for the next Sleep to look at (suspects.ts).
      const close = (o.near?.candidates ?? []).filter((x) => x.sim >= NEAR_SIMILARITY)
      if (close.length > 0) await keepClose(db, brainId, id, close)
      await emit(db, c, { brainId, kind: 'entry.saved', targetId: id, label: p.title })
      receipt = {
        entryId: id,
        revision: 1,
        at: now.toISOString(),
        deduplicated: false,
        repeatCount: 1,
        redactions: p.redactions,
        similar: [],
      }
    }
  }
  // What this session wrote gets no evidence from it (spec learning-memory C2, CA-B4, C13).
  const ek = await db.one<{ evidence_key: string }>('SELECT evidence_key FROM sessions WHERE id = $1', [
    sessionId,
  ])
  // An absorbed save wrote nothing of its own: the entry stays the other session's.
  if (ek && !absorbed) await noteWrite(db, { brainId, evidenceKey: ek.evidence_key, itemId: receipt.entryId })
  if (o.near?.status === 'unavailable') receipt.meaning = 'unavailable'
  // The declaration of this write: counted, then kept per revision, key and session that declared it, with only what was
  // accepted, redacted (review round 1, E4). Empty: «I used nothing». Saving the same again adds to it, never takes off.
  if (o.used !== undefined) {
    receipt.used = await declareUse(c, db, brainId, sessionId, o.used, receipt)
    const kept = receipt.used.filter((u) => u.status !== 'rejected').map((u) => redact(u.id).text)
    await db.query(
      `INSERT INTO entry_declarations AS d (entry_id, revision, account_id, credential_id, session_id, used, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (entry_id, revision, credential_id, session_id) DO UPDATE SET at = EXCLUDED.at,
         used = d.used || ARRAY(SELECT x FROM unnest(EXCLUDED.used) WITH ORDINALITY AS n(x, o)
                                 WHERE x <> ALL (d.used) ORDER BY o)`,
      [receipt.entryId, receipt.revision, who.accountId, who.credential.id, sessionId, kept, now],
    )
  }
  receipt.similar = await similarTo(
    db,
    brainId,
    receipt.entryId,
    p.topic,
    o.alike === false ? '' : `${p.title} ${p.content}`,
    (o.near?.candidates ?? []).filter((x) => x.sim >= NEAR_SIMILARITY).map((x) => x.id),
    now,
  )
  if (topicNote) receipt.topicNote = topicNote
  await touch(db, sessionId, now)
  if (keyHash && requestHash) {
    await db.query(
      'INSERT INTO request_keys (credential_id, key, request_hash, receipt, created_at) VALUES ($1, $2, $3, $4, $5)',
      [who.credential.id, keyHash, requestHash, JSON.stringify(receipt), now],
    )
  }
  return canonical(receipt)
}

async function revisionRow(
  db: Db,
  entryId: string,
  revision: number,
  p: Prepared,
  by: { authorId: string; credentialId: string; onBehalfId: string | null; stampedRef: string | null },
  at: Date,
  sessionId: string | null = null,
): Promise<void> {
  await db.query(
    `INSERT INTO entry_revisions (entry_id, revision, type, title, content, applies_to, tags, refs, author_id,
       credential_id, on_behalf_id, stamped_ref, created_at, session_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      entryId,
      revision,
      p.type,
      p.title,
      p.content,
      p.appliesTo,
      p.tags,
      p.refs,
      by.authorId,
      by.credentialId,
      by.onBehalfId,
      by.stampedRef,
      at,
      sessionId,
    ],
  )
}

export async function saveEntry(ctx: Ctx, slug: string, input: EntryInput): Promise<Receipt> {
  if (input.type === 'correction') {
    throw invalid(
      'Agents cannot write corrections; only people can.',
      'Save it as a "learning" or "preference" entry instead.',
    )
  }
  // H7: redact first, then the role, the brain's exclusion and the accepted warning, then the vector, then the
  // transaction. No unredacted text reaches the provider; nothing is sent for whoever may not write.
  const p = prepare(input)
  let near: NearMeaning | undefined
  if (!p.topic && p.type !== 'summary') {
    const { brain, role } = await inBrain(ctx, { slug })
    await allow(ctx, 'journal.write', { role, brainStatus: brain.status }, brain.id)
    const m = await meaningMatches(ctx, [brain.id], `${p.title}\n${p.content}`, ['entry'])
    near = {
      status: m.status,
      candidates: m.entries.ids.map((id, i) => ({ id, sim: m.entries.sims[i] ?? 0 })),
      ...(m.vector ? { vector: m.vector } : {}),
    }
  }
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await toWrite(c, input, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      await allow(c, 'journal.write', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    })
    return write(ctx, db, brain.id, p, agentWriter(ctx), { ...compactO(input), ...(near ? { near } : {}) })
  })
}

// Whether they may save, and where. One that declares what it used counts on pages too, so it shares the turn of the
// wiki (wiki/turn.ts).
const toWrite = <T extends InBrain>(
  c: Ctx,
  input: { used?: string[] },
  may: (lock: boolean) => Promise<T>,
): Promise<T> => (input.used?.length ? sharedTurn(c, may, { notes: false }) : may(true))

const compactO = (i: { sessionId?: string; requestKey?: string; used?: string[] }) => ({
  ...(i.sessionId !== undefined ? { sessionId: i.sessionId } : {}),
  ...(i.requestKey !== undefined ? { requestKey: i.requestKey } : {}),
  ...(i.used !== undefined ? { used: i.used } : {}),
})

// A usage declaration made when saving (spec learning-memory C4, C2): each id checked against what was shown to this
// account in the session (or the 24 hours before it opened), then counted through the one door of the evidence.
async function declareUse(
  ctx: Ctx,
  db: Db,
  brainId: string,
  sessionId: string,
  used: string[],
  receipt: Receipt,
): Promise<UsedOutcome[]> {
  const s = (await db.one('SELECT id, evidence_key, work, opened_at, closed_at FROM sessions WHERE id = $1', [
    sessionId,
  ])) as Row
  const ids = [...new Set(used)]
  const shown = await acceptable(
    db,
    {
      brainId,
      accountId: ctx.who.accountId,
      openedAt: s.opened_at as Date,
      closedAt: (s.closed_at as Date) ?? null,
    },
    ids,
  )
  const session = { id: String(s.id), evidenceKey: String(s.evidence_key), work: s.work as Work }
  const written = await writtenBy(db, ctx, { brainId, session, ids })
  const c = classifyDeclared(ids, { acceptable: shown, written, work: session.work })
  const kinds = new Map(
    (
      await db.query<{ id: string; kind: 'entry' | 'page' }>(
        `SELECT id, 'entry' AS kind FROM entries WHERE brain_id = $1 AND id = ANY($2::text[]) AND state <> 'purged'
         UNION ALL SELECT id, 'page' FROM pages WHERE brain_id = $1 AND id = ANY($2::text[])`,
        [brainId, c.counted],
      )
    ).map((r) => [r.id, r.kind]),
  )
  const facts = c.counted
    .filter((id) => kinds.has(id))
    .map((id) => ({
      brainId,
      kind: kinds.get(id) as 'entry' | 'page',
      itemId: id,
      fact: 'used' as const,
      session,
      // Scoped to the declaring key: a save absorbed by another account's entry keeps the same entry and revision, and
      // must still count its own use (review round 2, G1).
      cause: `save:${receipt.entryId}:${receipt.revision}:${session.evidenceKey}`,
    }))
  const outcomes = new Map((await recordFacts(db, ctx, facts)).map((o) => [o.itemId, o]))
  const reasons = new Map([...c.rejected, ...c.noEvidence].map((x) => [x.id, x]))
  return ids.map((id): UsedOutcome => refusedId(outcomeOf(id)))
  function outcomeOf(id: string): UsedOutcome {
    const o = outcomes.get(id)
    if (o) return { id, status: o.status, ...(o.reason ? { reason: o.reason } : {}) }
    const r = reasons.get(id)
    if (r)
      return {
        id,
        status: c.rejected.some((x) => x.id === id) ? 'rejected' : 'no_evidence',
        reason: r.reason,
      }
    return { id, status: 'rejected', reason: NOT_SHOWN }
  }
}

// A person's correction written in the web, inside a transaction the caller holds: a curator returning
// a wiki proposal leaves the reason as a correction for the agent that proposed (spec B2 «Devolver»); so does
// a key that decides with the permission to write to the wiki (spec v0.7).
export async function webCorrection(
  ctx: Ctx,
  db: Db,
  brainId: string,
  input: { title: string; content: string; appliesTo?: string; refs?: string[] },
  // A key with the permission to write to the wiki decided (spec v0.7): its owner returns it, through it.
  o: { decidedByKey?: boolean } = {},
): Promise<Receipt> {
  if (!o.decidedByKey && (ctx.who.credential.kind !== 'web' || ctx.who.kind !== 'person')) {
    throw invalid('Only a person in the web writes corrections this way.', 'Use the rsc-brain web.')
  }
  await refuseInSleep({ ...ctx, db }, brainId, 'write corrections')
  return write(
    { ...ctx, db },
    db,
    brainId,
    prepare({ ...input, type: 'correction' }),
    { onBehalfId: null },
    {},
  )
}

// A person's correction, written by that person in the web (spec B6 «Add a correction», B1): about a
// page of the wiki or an entry of the journal, which it names in its references ("page:<address>",
// "entry:<id>"), and optionally addressed to an agent. It enters the context of the agents it touches
// (B3): the one it applies to, and any agent whose task is about its page or its words.
export async function addCorrection(
  ctx: Ctx,
  slug: string,
  input: {
    title: string
    content: string
    appliesTo?: string
    page?: string
    entry?: string
    requestKey?: string
  },
): Promise<Receipt> {
  if (input.page !== undefined && input.entry !== undefined)
    throw invalid('A correction is about one page or one entry, not both.', 'Send "page" or "entry".')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug }, 'share')
    await allow(c, 'correction.write', { role, brainStatus: brain.status }, brain.id)
    const refs: string[] = []
    if (input.page !== undefined) {
      const page = await db.one<{ address: string }>(
        "SELECT address FROM pages WHERE brain_id = $1 AND address = $2 AND status <> 'retired'",
        [brain.id, input.page.trim()],
      )
      if (!page) throw pageNotFound(input.page.trim())
      refs.push(`page:${page.address}`)
    }
    if (input.entry !== undefined) {
      const e = await db.one<{ id: string }>(
        "SELECT id FROM entries WHERE id = $1 AND brain_id = $2 AND state = 'active'",
        [input.entry.trim(), brain.id],
      )
      if (!e) throw notFound('entry')
      refs.push(`entry:${e.id}`)
    }
    const p = prepare({
      type: 'correction',
      title: input.title,
      content: input.content,
      refs,
      ...(input.appliesTo?.trim() ? { appliesTo: input.appliesTo.trim() } : {}),
    })
    return write(ctx, db, brain.id, p, { onBehalfId: null }, compactO(input))
  })
}

// A person's correction, relayed by a service account with its main key (Factory's gate). The person
// must be an active contributor or curator of the brain; corrections never carry a topic.
export async function relayCorrection(
  ctx: Ctx,
  slug: string,
  input: Omit<EntryInput, 'type' | 'topic'> & { onBehalf: string },
): Promise<Receipt> {
  const p = prepare({ ...input, type: 'correction' })
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, person } = await toWrite(c, input, async (lock) => {
      const { brain, role } = await inBrain(c, { slug }, lock ? 'share' : null)
      const person = await db.one<{ id: string }>(
        `SELECT id FROM accounts WHERE ${NAMED} AND kind = 'person' AND status = 'active'`,
        [input.onBehalf.trim()],
      )
      const onBehalfRole = person ? await memberRole(db, brain.id, person.id) : null
      await allow(c, 'correction.relay', { role, brainStatus: brain.status, onBehalfRole }, brain.id)
      return { brain, role, person }
    })
    await refuseInSleep(c, brain.id, 'write corrections', input.sessionId)
    return write(ctx, db, brain.id, p, { onBehalfId: person?.id ?? null }, compactO(input))
  })
}

export async function suggestTopic(
  ctx: Ctx,
  slug: string,
  title: string,
): Promise<{ suggested: string; similar: { topic: string; title: string }[] }> {
  const { brain } = await inBrain(ctx, { slug })
  const suggested = suggestKey(title)
  const ws = words(title)
  const rows = ws.length
    ? await ctx.db.query<{ topic: string; title: string }>(
        `SELECT topic, title FROM entries
          WHERE brain_id = $1 AND topic IS NOT NULL AND state = 'active'
            AND (to_tsvector('simple', brain_unaccent(replace(replace(topic, '/', ' '), '-', ' ') || ' ' || title))
                 @@ to_tsquery('simple', $2))
          ORDER BY updated_at DESC LIMIT 5`,
        [brain.id, ws.join(' | ')],
      )
    : []
  return { suggested, similar: rows }
}

export type Entry = {
  id: string
  brainId: string
  sessionId: string
  type: EntryType
  topic: string | null
  title: string
  content: string
  appliesTo: string | null
  tags: string[]
  refs: string[]
  authorId: string
  onBehalfId: string | null
  ref: string | null
  revision: number
  repeatCount: number
  pinned: boolean
  reviewAfter: string | null
  expiresAt: string | null
  // When it leaves search and context (spec learning-memory B2): the date set by hand, or its type's lifetime from
  // when it was written; null when it does not lapse. Only where it is read alone.
  lapsesAt?: string | null
  state: 'active' | 'forgotten' | 'purged'
  supersededBy: string | null
  compiled: boolean
  createdAt: string
  updatedAt: string
  // The usage declaration of its last write (spec learning-memory C4): only for the curators and its writer (rule 7).
  usedDeclared?: string[] | null
}

// What entries declared they used, for one caller (pack rule 7, analyze H5, review round 1 E4): the curators see the
// newest declaration of each entry's current revision; anyone else only one made with its own key or account, and a short
// key only its own (the account of its service has the keys of every step). An entry
// with nothing the caller may see has no field.
export async function declarationsFor(
  db: Db,
  rows: Row[],
  role: string | null,
  who: { accountId: string; credential: { id: string; kind: string } },
): Promise<Map<string, { usedDeclared: string[] | null }>> {
  const out = new Map<string, { usedDeclared: string[] | null }>()
  if (rows.length === 0) return out
  const curator = role === 'curator'
  // Of the caller's own key, else of the last key that declared: all it said, in whatever sessions, in that order.
  const found = await db.query<{ entry_id: string; used: string[]; credential_id: string; at: Date }>(
    `SELECT d.entry_id, d.used, d.credential_id, d.at
       FROM entry_declarations d JOIN entries e ON e.id = d.entry_id AND e.revision = d.revision
      WHERE d.entry_id = ANY($1::text[])
        AND ($2 OR d.credential_id = $3 OR (d.account_id = $4 AND NOT $5))
      ORDER BY d.at, d.session_id`,
    [
      rows.map((r) => String(r.id)),
      curator,
      who.credential.id,
      who.accountId,
      who.credential.kind === 'short',
    ],
  )
  const from = new Map<string, string>()
  for (const f of found) if (from.get(f.entry_id) !== who.credential.id) from.set(f.entry_id, f.credential_id)
  for (const f of found)
    if (from.get(f.entry_id) === f.credential_id)
      out.set(f.entry_id, {
        usedDeclared: [...new Set([...(out.get(f.entry_id)?.usedDeclared ?? []), ...f.used])],
      })
  if (curator) for (const r of rows) if (!out.has(String(r.id))) out.set(String(r.id), { usedDeclared: null })
  return out
}

const iso = (v: unknown) => (v == null ? null : (v as Date).toISOString())

export const entryOf = (r: Row): Entry => ({
  id: String(r.id),
  brainId: String(r.brain_id),
  sessionId: String(r.session_id),
  type: r.type as EntryType,
  topic: r.topic == null ? null : String(r.topic),
  title: String(r.title),
  content: String(r.content),
  appliesTo: r.applies_to == null ? null : String(r.applies_to),
  tags: (r.tags as string[]) ?? [],
  refs: (r.refs as string[]) ?? [],
  authorId: String(r.author_id),
  onBehalfId: r.on_behalf_id == null ? null : String(r.on_behalf_id),
  ref: r.stamped_ref == null ? null : String(r.stamped_ref),
  revision: Number(r.revision),
  repeatCount: Number(r.repeat_count),
  pinned: Boolean(r.pinned),
  reviewAfter: iso(r.review_after),
  expiresAt: iso(r.expires_at),
  state: r.state as Entry['state'],
  supersededBy: r.superseded_by == null ? null : String(r.superseded_by),
  compiled: Boolean(r.compiled),
  createdAt: iso(r.created_at) as string,
  updatedAt: iso(r.updated_at) as string,
})

// Closing a session with its summary: a `summary` entry in that session, then the session is closed
// and points at it (spec B1 «Sesiones», CA8).
export type Lesson = { type?: string; title: string; content: string; appliesTo?: string; tags?: string[] }
export type CloseInput = {
  title?: string
  content: string
  requestKey?: string
  // Spec learning-memory B3: the lessons the session takes, what it used, what misled it (with a note).
  learnings?: Lesson[]
  used?: string[]
  misleading?: { id: string; note?: string }[]
  // What a Sleep leaves for a person, redacted (sleep.ts).
  left?: string
}
export type Closed = {
  declared: boolean
  summary: string
  learnings: {
    index: number
    status: 'saved' | 'absorbed' | 'rejected'
    entryId?: string
    reason?: string
    // The entries close to it in meaning, as the receipt of a save names them.
    similar?: Similar[]
  }[]
  used: ItemOutcome[]
  misleading: ItemOutcome[]
  unused: number
}

// Closing a session with its summary: a `summary` entry in that session, then the session is closed
// and points at it (spec B1 «Sesiones», CA8). With spec learning-memory B3, in the same transaction and accepting what
// is right: the lessons (each through the filter of B1), what it used, what misled it, «unused» when it declared, and
// the snapshot for Memory health. The answer keeps the summary's receipt on top, as before, and adds «closed» (R3).
export async function summarizeSession(
  ctx: Ctx,
  sessionId: string,
  input: CloseInput,
): Promise<Receipt & { closed?: Closed }> {
  const p = prepare({
    type: 'summary',
    title: input.title?.trim() || 'Session summary',
    content: input.content,
  })
  // Each lesson checked and redacted first; one that is wrong is rejected with its reason (partial acceptance).
  const lessons = (input.learnings ?? []).map((l, index) => {
    try {
      if (l.type === 'correction' || l.type === 'summary')
        throw invalid(
          `A lesson cannot be a ${l.type}.`,
          'Save it as a learning; only people write corrections.',
        )
      return {
        index,
        p: prepare({
          type: l.type ?? 'learning',
          title: l.title,
          content: l.content,
          ...(l.appliesTo !== undefined ? { appliesTo: l.appliesTo } : {}),
          ...(l.tags !== undefined ? { tags: l.tags } : {}),
        }),
      }
    } catch (err) {
      return { index, error: err instanceof Error ? err.message : 'invalid lesson' }
    }
  })
  // H7 for lessons: the role and the meaning of each, outside the transaction, on the redacted text.
  const near = new Map<number, NearMeaning>()
  const pre = await ctx.db.one('SELECT * FROM sessions WHERE id = $1', [sessionId])
  // Whoever does not own the session gets the transaction's 404 before any lesson leaves for the provider (G4).
  if (lessons.some((l) => l.p) && (!pre || !(await ownsSession(ctx.db, ctx.who, pre))))
    throw notFound('session')
  if (pre && lessons.some((l) => l.p)) {
    const { brain, role } = await brainWith(ctx, 'session', pre.brain_id)
    await allow(ctx, 'journal.write', { role, brainStatus: brain.status }, brain.id)
    // One wait for them all: past it the rest are saved without asking, as when the provider is down.
    const until = Date.now() + QUERY_TIMEOUT_MS
    for (const l of lessons) {
      if (!l.p) continue
      const m = await meaningMatches(ctx, [brain.id], `${l.p.title}\n${l.p.content}`, ['entry'], until)
      near.set(l.index, {
        status: m.status,
        candidates: m.entries.ids.map((id, i) => ({ id, sim: m.entries.sims[i] ?? 0 })),
        ...(m.vector ? { vector: m.vector } : {}),
      })
    }
  }
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const may = async (lock: boolean) => {
      const at = await ownSession(c, sessionId, lock)
      await allow(c, 'journal.write', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    }
    // What it used and what misled it are pages too: a close that says so shares the turn of the wiki (wiki/turn.ts).
    const says = input.used !== undefined || Boolean(input.misleading?.length)
    // A Sleep closes in the turn, as it was opened, and its words are of the whole memory (sleep.ts).
    const sleep = await sleepStateOf(db, sessionId)
    const { s, brain, purged } = sleep
      ? await inTurn(c, may, { notes: true })
      : says
        ? await sharedTurn(c, may, { notes: Boolean(input.misleading?.some((m) => m.note?.trim())) })
        : { ...(await may(true)), purged: false }
    const asked = { sessionId, ...(input.left === undefined ? {} : { left: input.left }) }
    if (s.status !== 'open') {
      // A retry of the summary that closed it gets the same answer back (CA5, CA-C15).
      if (input.requestKey !== undefined) {
        const seen = await db.one<{ request_hash: string; receipt: Receipt & { closed?: Closed } }>(
          'SELECT request_hash, receipt FROM request_keys WHERE credential_id = $1 AND key = $2',
          [ctx.who.credential.id, sha(input.requestKey)],
        )
        // Whoever closes a Sleep with other words is not told that they were kept.
        if (seen && sleep && seen.request_hash !== requestHashOf(brain.id, p, agentWriter(ctx), asked))
          throw keyReused()
        if (seen && seen.receipt.entryId === s.summary_entry_id)
          return {
            ...canonical(seen.receipt),
            ...(seen.receipt.closed ? { closed: canonicalClosed(seen.receipt.closed) } : {}),
          }
      }
      if (sleep && (await sleepStateOf(db, sessionId)) === 'left') throw await sleepEnded(db, sessionId)
      throw conflict('session_closed', 'That session is already closed.', 'Open a new session for new work.')
    }
    if (purged) throw purgedMeanwhile()
    // Every item its lessons, its declaration and its «unused» may count on, locked before the first of them.
    const counts = input.used === undefined ? [] : await counted(db, sessionId)
    const there = await lockAll(
      db,
      ctx.who,
      brain.id,
      lessons.flatMap((l) => (l.p ? [l.p] : [])),
      [...(input.used ?? []), ...(input.misleading ?? []).map((m) => m.id), ...counts.map((x) => x.id)],
    )
    const shown = counts.filter((x) => there.has(x.id))
    const receipt = await write(ctx, db, brain.id, p, agentWriter(ctx), {
      ...asked,
      ...(input.requestKey !== undefined ? { requestKey: input.requestKey } : {}),
    })
    const learnings: Closed['learnings'] = []
    for (const l of lessons) {
      if (!l.p) {
        learnings.push({ index: l.index, status: 'rejected', reason: l.error ?? 'invalid lesson' })
        continue
      }
      const n = near.get(l.index)
      const r = await write(ctx, db, brain.id, l.p, agentWriter(ctx), {
        sessionId,
        // The answer of a close names only what is close to a lesson in meaning, and looking for the rest goes through
        // every entry with one of its words, lesson after lesson, with the turn shared.
        alike: false,
        ...(n ? { near: n } : {}),
      })
      const similar = r.similar.filter((x) => x.why === 'meaning')
      learnings.push({
        index: l.index,
        status: r.deduplicated ? 'absorbed' : 'saved',
        entryId: r.entryId,
        ...(similar.length > 0 ? { similar } : {}),
      })
    }
    const declared = input.used !== undefined
    const facts = await declareAtClose(c, db, s, {
      shown,
      ...(input.used !== undefined ? { used: input.used } : {}),
      ...(input.misleading !== undefined ? { misleading: input.misleading } : {}),
    })
    const now = ctx.clock()
    await db.query(
      "UPDATE sessions SET status = 'closed', summary_entry_id = $2, closed_at = $3, declared = $4 WHERE id = $1",
      [sessionId, receipt.entryId, now, declared],
    )
    if (sleep) await sleepClosed(c, brain.id, sessionId, input.left ?? '')
    if (declared)
      await snapshot(
        c,
        db,
        s,
        shown,
        facts.used.filter((u) => u.status !== 'rejected').map((u) => u.id),
        now,
      )
    await emit(db, c, { brainId: brain.id, kind: 'session.closed', targetId: sessionId, label: p.title })
    const closed: Closed = { declared, summary: receipt.entryId, learnings, ...facts }
    // The whole answer is what a retry gets back (CA-C15): ids, statuses and reasons, never notes.
    if (input.requestKey !== undefined)
      await db.query('UPDATE request_keys SET receipt = $3 WHERE credential_id = $1 AND key = $2', [
        ctx.who.credential.id,
        sha(input.requestKey),
        JSON.stringify({ ...receipt, closed }),
      ])
    return { ...receipt, closed: canonicalClosed(closed) }
  })
}

// The same «closed», field for field and in the same order, fresh or replayed (stored as jsonb, which sorts keys).
function canonicalClosed(c: Closed): Closed {
  const item = (u: ItemOutcome): ItemOutcome => ({
    id: u.id,
    status: u.status,
    ...(u.reason ? { reason: u.reason } : {}),
  })
  return {
    declared: c.declared,
    summary: c.summary,
    learnings: c.learnings.map((l) => ({
      index: l.index,
      status: l.status,
      ...(l.entryId ? { entryId: l.entryId } : {}),
      ...(l.reason ? { reason: l.reason } : {}),
      ...(l.similar
        ? { similar: l.similar.map((x) => ({ entryId: x.entryId, title: x.title, why: x.why })) }
        : {}),
    })),
    used: c.used.map(item),
    misleading: c.misleading.map(item),
    unused: c.unused,
  }
}

export type Revision = {
  revision: number
  type: string
  title: string
  content: string
  appliesTo: string | null
  tags: string[]
  refs: string[]
  authorId: string
  authorName: string
  createdAt: string
}

type Named = { id: string; name: string }
// Who wrote an entry and with what (the client named when it was written), for a person to read
// («Claude Code of Eric»); and, for a forgotten
// one (curators only see it), who forgot it, when and why.
export type Byline = {
  author: Named
  onBehalf: Named | null
  client: string | null
  forgotten: { by: Named; reason: string; at: string } | null
}

export async function bylines(db: Db, ids: string[]): Promise<Map<string, Byline>> {
  const out = new Map<string, Byline>()
  if (ids.length === 0) return out
  const rows = await db.query(
    `SELECT e.id, e.state, e.forgotten_reason, e.forgotten_at, a.id AS a_id, a.name AS a_name,
            o.id AS o_id, o.name AS o_name, f.id AS f_id, f.name AS f_name, e.client
       FROM entries e JOIN accounts a ON a.id = e.author_id
       LEFT JOIN accounts o ON o.id = e.on_behalf_id
       LEFT JOIN accounts f ON f.id = e.forgotten_by
      WHERE e.id = ANY($1)`,
    [ids],
  )
  for (const r of rows) {
    out.set(String(r.id), {
      author: { id: String(r.a_id), name: String(r.a_name) },
      onBehalf: r.o_id == null ? null : { id: String(r.o_id), name: String(r.o_name) },
      client: r.client == null ? null : String(r.client),
      forgotten:
        r.state === 'forgotten' && r.f_id != null
          ? {
              by: { id: String(r.f_id), name: String(r.f_name) },
              reason: String(r.forgotten_reason ?? ''),
              at: (r.forgotten_at as Date).toISOString(),
            }
          : null,
    })
  }
  return out
}

export const withByline = (e: Entry, b: Byline | undefined): Entry & Byline => ({
  ...e,
  author: b?.author ?? { id: e.authorId, name: '' },
  onBehalf: b?.onBehalf ?? null,
  client: b?.client ?? null,
  forgotten: b?.forgotten ?? null,
})

// The session an entry is in, named for a person (its purpose; the session a key gets by writing without
// opening one has its day instead), with its client and author: the web names a session the same
// everywhere («Web edits · Eric», «Unnamed work · Codex»).
export type SessionRef = {
  id: string
  purpose: string
  day: string | null
  client: string | null
  author: { id: string; name: string }
}

export async function sessionRefs(db: Db, ids: string[]): Promise<Map<string, SessionRef>> {
  const out = new Map<string, SessionRef>()
  if (ids.length === 0) return out
  const rows = await db.query(
    `SELECT s.id, s.purpose, s.day, s.client, s.account_id, a.name AS author_name
       FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ANY($1)`,
    [[...new Set(ids)]],
  )
  for (const r of rows) {
    out.set(String(r.id), {
      id: String(r.id),
      purpose: String(r.purpose),
      day: dayText(r.day),
      client: r.client == null ? null : String(r.client),
      author: { id: String(r.account_id), name: String(r.author_name) },
    })
  }
  return out
}

// The relations of an entry, both ways, with the other entry's title — unless that one is purged, or
// forgotten and the reader is not a curator (forgotten entries leave the ordinary journal, spec B1). Then
// the reason goes too: it was written about the other entry and can repeat what it said.
export type EntryRelation = {
  id: string
  kind: string
  status: string
  direction: 'out' | 'in'
  other: { id: string; title: string | null; type: string; state: string }
  reason: string | null
  by: Named
  createdAt: string
}

async function relationsOf(db: Db, id: string, curator: boolean): Promise<EntryRelation[]> {
  const rows = await db.query(
    `SELECT r.*, ac.name AS by_name, o.id AS o_id, o.title AS o_title, o.type AS o_type, o.state AS o_state
       FROM relations r JOIN accounts ac ON ac.id = r.created_by
       JOIN entries o ON o.id = CASE WHEN r.from_id = $1 THEN r.to_id ELSE r.from_id END
      WHERE r.from_id = $1 OR r.to_id = $1 ORDER BY r.created_at, r.id LIMIT 200`,
    [id],
  )
  return rows.map((r) => {
    const hidden = r.o_state === 'purged' || (r.o_state === 'forgotten' && !curator)
    return {
      id: String(r.id),
      kind: String(r.kind),
      status: String(r.status),
      direction: r.from_id === id ? 'out' : 'in',
      other: {
        id: String(r.o_id),
        title: hidden ? null : String(r.o_title),
        type: String(r.o_type),
        state: String(r.o_state),
      },
      reason: hidden ? null : String(r.reason),
      by: { id: String(r.created_by), name: String(r.by_name) },
      createdAt: (r.created_at as Date).toISOString(),
    }
  })
}

// Reading one entry. A forgotten entry is visible only to curators; a purged one only shows the mark
// of the purge (spec B1 «Corregir, olvidar y purgar»).
export async function getEntry(
  ctx: Ctx,
  id: string,
  o: { history?: boolean; session?: string } = {},
): Promise<{ entry: Entry & Byline; session: SessionRef; relations: EntryRelation[]; history?: Revision[] }> {
  const row = await ctx.db.one(`SELECT e.*, ${lapsesAt('e')} AS lapses_at FROM entries e WHERE e.id = $1`, [
    id,
  ])
  if (!row) throw notFound('entry')
  const { role } = await brainWith(ctx, 'entry', row.brain_id)
  if (row.state === 'forgotten' && role !== 'curator') throw notFound('entry')
  const entry = withByline(
    {
      ...entryOf(row),
      lapsesAt: iso(row.lapses_at),
      ...(await declarationsFor(ctx.db, [row], role, ctx.who)).get(id),
    },
    (await bylines(ctx.db, [id])).get(id),
  )
  const relations = row.state === 'purged' ? [] : await relationsOf(ctx.db, id, role === 'curator')
  const session = (await sessionRefs(ctx.db, [entry.sessionId])).get(entry.sessionId) as SessionRef
  // A purged entry's mark is shown, but its id never goes back into the trail (CA13).
  if (row.state !== 'purged') {
    await track(ctx.db, ctx, {
      brainId: entry.brainId,
      kind: 'read',
      resultIds: [entry.id],
      label: entry.title,
      items: [{ kind: 'entry', id: entry.id, type: entry.type, via: 'direct', origin: 'entry', shown: true }],
      ...(o.session ? { session: o.session } : {}),
    })
  }
  if (!o.history || row.state === 'purged') return { entry, session, relations }
  const revs = await ctx.db.query(
    `SELECT r.*, a.name AS author_name FROM entry_revisions r JOIN accounts a ON a.id = r.author_id
      WHERE r.entry_id = $1 ORDER BY r.revision`,
    [id],
  )
  return {
    entry,
    session,
    relations,
    history: revs.map((r) => ({
      revision: Number(r.revision),
      type: String(r.type),
      title: String(r.title),
      content: String(r.content),
      appliesTo: r.applies_to == null ? null : String(r.applies_to),
      tags: (r.tags as string[]) ?? [],
      refs: (r.refs as string[]) ?? [],
      authorId: String(r.author_id),
      authorName: String(r.author_name),
      createdAt: (r.created_at as Date).toISOString(),
    })),
  }
}
