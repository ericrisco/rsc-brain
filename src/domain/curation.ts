// Changing what is already in the journal (spec B1 «Corregir, olvidar y purgar», «Fijar, revisar y
// caducar»). Edits go against the revision the caller saw. Corrections — a person's words — are changed
// or forgotten only by a person in the web, never with a key (pack rule 4); and no edit turns an entry
// into a correction or a correction into something else.

import { createHash } from 'node:crypto'
import { conflict, invalid, notFound } from '../core/errors.ts'
import type { Db, Row } from '../db/db.ts'
import { sendAll } from '../mail/mail.ts'
import { normalize, redact, redactAll } from '../privacy/redact.ts'
import { asAdmin } from './admin-turn.ts'
import { audit } from './audit.ts'
import { addMember } from './brains.ts'
import { allow, brainWith, type Ctx, type InBrain, ok, personInWeb } from './context.ts'
import { type Entry, entryOf, fitsOnceRedacted, validate } from './entries.ts'
import { emit } from './events.ts'
import { lockMeaning } from './meaning.ts'
import { nearHash } from './near.ts'
import { tellCurators } from './notices.ts'
import { quoter, type Text } from './quotes.ts'
import { refuseInSleep, TITLES } from './sleep.ts'
import { wikiTurn } from './wiki/turn.ts'

const PERSONS_ONLY = () =>
  invalid(
    'A correction is a person’s word; it is changed or forgotten by a person, in the web.',
    'Ask a curator of the brain to do it in the web, or write a new entry.',
  )

async function load(ctx: Ctx, db: Db, id: string): Promise<{ row: Row; at: InBrain }> {
  // The brain before what is under it, as everyone (the order of locks: wiki/turn.ts).
  const of = await db.one<{ brain_id: string }>('SELECT brain_id FROM entries WHERE id = $1', [id])
  if (!of) throw notFound('entry')
  const at = await brainWith({ ...ctx, db }, 'entry', of.brain_id, 'share')
  const row = await db.one('SELECT * FROM entries WHERE id = $1 FOR UPDATE', [id])
  if (!row) throw notFound('entry')
  if (row.state === 'purged') throw notFound('entry')
  if (row.state === 'forgotten' && at.role !== 'curator') throw notFound('entry')
  return { row, at }
}

const isOwner = (ctx: Ctx, row: Row) => row.author_id === ctx.who.accountId

export type EntryEdit = {
  baseRevision: number
  type?: string
  title?: string
  content?: string
  appliesTo?: string | null
  tags?: string[]
  refs?: string[]
}

export async function editEntry(ctx: Ctx, id: string, e: EntryEdit): Promise<Entry> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { row, at } = await load(ctx, db, id)
    await allow(
      c,
      'entry.edit',
      { role: at.role, isOwner: isOwner(ctx, row), brainStatus: at.brain.status },
      at.brain.id,
    )
    if (row.type === 'correction' && !personInWeb(ctx)) throw PERSONS_ONLY()
    if (e.type !== undefined && (e.type === 'correction') !== (row.type === 'correction')) {
      throw invalid(
        'An entry does not become a correction, nor a correction another type, by editing it.',
        'Write a new correction in the web, or a new entry of the other type.',
      )
    }
    if (row.state !== 'active') {
      throw conflict(
        'entry_forgotten',
        'This entry is forgotten.',
        'Recover it first (curators), then edit it.',
      )
    }
    if (Number(row.revision) !== e.baseRevision) {
      const err = conflict(
        'entry_changed',
        `The entry changed since revision ${e.baseRevision}; it is now at revision ${row.revision}.`,
        'Read the current version (in "current"), apply your change to it and send it with its revision.',
      )
      err.current = entryOf(row)
      throw err
    }
    // The same checks as a save, before and after redaction (spec B1 «Bordes y errores»).
    const type = e.type ?? String(row.type)
    const appliesTo = e.appliesTo === undefined ? (row.applies_to as string | null) : e.appliesTo
    const fields = {
      title: (e.title ?? String(row.title)).trim(),
      content: e.content ?? String(row.content),
      tags: (e.tags ?? (row.tags as string[])).map((t) => t.trim()),
      refs: (e.refs ?? (row.refs as string[])).map((t) => t.trim()),
    }
    validate({ type, ...fields, ...(appliesTo == null ? {} : { appliesTo: appliesTo.trim() }) })
    const r = redactAll({ ...fields, appliesTo: appliesTo?.trim() ?? null })
    fitsOnceRedacted(r.fields)
    const now = ctx.clock()
    const revision = Number(row.revision) + 1
    const f = r.fields
    const norm = createHash('sha256')
      .update(normalize(`${f.title}\n${f.content}`))
      .digest('hex')
    const updated = await db.one(
      `UPDATE entries SET type = $2, title = $3, content = $4, applies_to = $5, tags = $6, refs = $7, revision = $8,
              norm_hash = $9, updated_at = $10, near_hash = $11 WHERE id = $1 RETURNING *`,
      [
        id,
        type,
        f.title,
        f.content,
        f.appliesTo,
        f.tags,
        f.refs,
        revision,
        norm,
        now,
        nearHash(String(f.title), String(f.content)),
      ],
    )
    await db.query(
      `INSERT INTO entry_revisions (entry_id, revision, type, title, content, applies_to, tags, refs, author_id, credential_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        id,
        revision,
        type,
        f.title,
        f.content,
        f.appliesTo,
        f.tags,
        f.refs,
        ctx.who.accountId,
        ctx.who.credential.id,
        now,
      ],
    )
    await emit(db, c, { brainId: at.brain.id, kind: 'entry.changed', targetId: id, label: String(f.title) })
    return entryOf(updated as Row)
  })
}

export async function forgetEntry(ctx: Ctx, id: string, reason: string): Promise<Entry> {
  const why = redact(reason.trim()).text
  if (!why || why.length > 500) throw invalid('Say why, in 1 to 500 characters.', 'Add a short reason.')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { row, at } = await load(ctx, db, id)
    await allow(
      c,
      'entry.forget',
      { role: at.role, isOwner: isOwner(ctx, row), brainStatus: at.brain.status },
      at.brain.id,
    )
    await refuseInSleep(c, at.brain.id, 'forget')
    if (row.type === 'correction' && !personInWeb(ctx)) throw PERSONS_ONLY()
    if (row.state === 'forgotten') return entryOf(row)
    const out = await db.one(
      `UPDATE entries SET state = 'forgotten', forgotten_by = $2, forgotten_reason = $3, forgotten_at = $4, updated_at = $4
        WHERE id = $1 RETURNING *`,
      [id, ctx.who.accountId, why, ctx.clock()],
    )
    await emit(db, c, { brainId: at.brain.id, kind: 'entry.changed', targetId: id, label: 'forgotten' })
    return entryOf(out as Row)
  })
}

export async function recoverEntry(ctx: Ctx, id: string): Promise<Entry> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { row, at } = await load(ctx, db, id)
    await allow(c, 'entry.pin', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
    if (row.type === 'correction' && !personInWeb(ctx)) throw PERSONS_ONLY()
    if (row.state === 'active') return entryOf(row)
    if (row.topic != null) {
      // The same lock a save to this topic takes: two recoveries, or a recovery and a save, in turn.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `topic:${row.brain_id}:${row.topic}`,
      ])
      const taken = await db.one(
        "SELECT id FROM entries WHERE brain_id = $1 AND topic = $2 AND state = 'active'",
        [row.brain_id, row.topic],
      )
      if (taken) {
        throw conflict(
          'topic_taken',
          `Another entry (${taken.id}) now holds the topic "${row.topic}".`,
          'Forget that entry first, or keep this one forgotten.',
        )
      }
    }
    const out = await db.one(
      `UPDATE entries SET state = 'active', forgotten_by = NULL, forgotten_reason = NULL, forgotten_at = NULL, updated_at = $2
        WHERE id = $1 RETURNING *`,
      [id, ctx.clock()],
    )
    await emit(db, c, { brainId: at.brain.id, kind: 'entry.changed', targetId: id, label: 'recovered' })
    return entryOf(out as Row)
  })
}

export async function pinEntry(ctx: Ctx, id: string, pinned: boolean): Promise<Entry> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { row, at } = await load(ctx, db, id)
    await allow(c, 'entry.pin', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
    if (row.state !== 'active')
      throw conflict('entry_forgotten', 'This entry is forgotten.', 'Recover it first.')
    const out = await db.one('UPDATE entries SET pinned = $2, updated_at = $3 WHERE id = $1 RETURNING *', [
      id,
      pinned,
      ctx.clock(),
    ])
    return entryOf(out as Row)
  })
}

function when(v: string | null | undefined, field: string): Date | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  const d = new Date(v)
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999)
    throw invalid(`"${field}" is not a date.`, 'Send an ISO date, or null to clear it.')
  return d
}

// Review-after and expiry dates: the author or a curator.
export async function scheduleEntry(
  ctx: Ctx,
  id: string,
  s: { reviewAfter?: string | null; expiresAt?: string | null },
): Promise<Entry> {
  const review = when(s.reviewAfter, 'reviewAfter')
  const expires = when(s.expiresAt, 'expiresAt')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { row, at } = await load(ctx, db, id)
    await allow(
      c,
      'entry.edit',
      { role: at.role, isOwner: isOwner(ctx, row), brainStatus: at.brain.status },
      at.brain.id,
    )
    // An expiry date takes a correction out of the context: the same as forgetting it.
    if (row.type === 'correction' && !personInWeb(ctx)) throw PERSONS_ONLY()
    if (expires) await refuseInSleep(c, at.brain.id, 'set when an entry expires')
    const out = await db.one(
      `UPDATE entries SET review_after = CASE WHEN $2 THEN $3::timestamptz ELSE review_after END,
              expires_at = CASE WHEN $4 THEN $5::timestamptz ELSE expires_at END, updated_at = $6
        WHERE id = $1 RETURNING *`,
      [id, review !== undefined, review ?? null, expires !== undefined, expires ?? null, ctx.clock()],
    )
    return entryOf(out as Row)
  })
}

// Purge: the administration, as a member of the brain (it joins as a reader if it is not one, which
// the brain's curators see). Content and history go; every derived copy goes with them (pack rule 2);
// a visible mark stays. Backups taken before keep the content until they rotate.
// The administration touches a brain's content only as a member (pack rule 3): if it is not one, it
// joins as a reader, which the audit and the brain's activity show, and its curators are told.
// Returns whether it joined.
export async function joinAsAdmin(c: Ctx, brainId: string, why: string): Promise<boolean> {
  const member = await c.db.one('SELECT role FROM memberships WHERE brain_id = $1 AND account_id = $2', [
    brainId,
    c.who.accountId,
  ])
  if (member) return false
  await addMember(c.db, brainId, c.who.accountId, 'reader', c.clock())
  await ok(c, 'admin.join', brainId, c.who.accountId, why)
  await emit(c.db, c, {
    brainId,
    kind: 'entry.changed',
    targetId: null,
    label: `${c.who.name} (administration) joined`,
  })
  const slug = String((await c.db.one('SELECT slug FROM brains WHERE id = $1', [brainId]))?.slug)
  const letters = await tellCurators(c.db, c.clock, {
    kind: 'admin.joined',
    brainId,
    before: [],
    by: c.who.accountId,
    everyone: true,
    subject: `The administration joined "${slug}"`,
    text: `${c.who.name} (administration) joined "${slug}" as a reader.`,
  })
  await c.db.after((db) => sendAll(db, c.clock, c.mail, letters))
  return true
}

// Purging one journal entry, inside the caller's transaction (spec B1 «Purgar», pack rule 2): its
// text goes from the entry, its history, pending wiki proposals, relation notes, the trail, the
// activity and stored receipts; the mark of who, when and why stays. Answers every text it ever had, for the notes that
// quote one (emptyNotes): whoever purges several empties them once.
export async function scrubEntry(c: Ctx, id: string, why: string): Promise<Text[]> {
  const before = await c.db.one<{ brain_id: string; title: string; content: string }>(
    'SELECT brain_id, title, content FROM entries WHERE id = $1',
    [id],
  )
  const brainId = String(before?.brain_id)
  const now = c.clock()
  // No vector of this text is stored while, or after, it is purged.
  await lockMeaning(c.db, brainId)
  await c.db.query(
    `UPDATE entries SET state = 'purged', title = '[purged]', content = '', applies_to = NULL, tags = '{}', refs = '{}',
              topic = NULL, pinned = false, near_hash = NULL, norm_hash = '', forgotten_reason = NULL, purged_by = $2, purged_reason = $3, purged_at = $4, updated_at = $4
        WHERE id = $1`,
    [id, c.who.accountId, why, now],
  )
  const revisions = await c.db.query<{ title: string; content: string }>(
    'SELECT title, content FROM entry_revisions WHERE entry_id = $1',
    [id],
  )
  await c.db.query('DELETE FROM entry_revisions WHERE entry_id = $1', [id])
  // Pending wiki proposals no longer carry it (spec B1 CA13): out of their sources and collected.
  await c.db.query(
    `UPDATE proposal_ops o SET op = jsonb_set(o.op, '{sources}',
              coalesce((SELECT jsonb_agg(s) FROM jsonb_array_elements(o.op -> 'sources') s WHERE s ->> 'entryId' IS DISTINCT FROM $1), '[]'))
        FROM proposals p
       WHERE p.id = o.proposal_id AND p.status = 'pending' AND o.op -> 'sources' @> jsonb_build_array(jsonb_build_object('entryId', $1::text))`,
    [id],
  )
  await c.db.query(
    "UPDATE proposals SET collected = array_remove(collected, $1) WHERE status = 'pending' AND $1 = ANY(collected)",
    [id],
  )
  // A relation's note can quote the entry; the relation stays, its note goes.
  await c.db.query("UPDATE relations SET reason = '' WHERE from_id = $1 OR to_id = $1", [id])
  await c.db.query('DELETE FROM trail WHERE result_ids @> ARRAY[$1::text]', [id])
  await c.db.query('DELETE FROM trail_counts WHERE target_id = $1', [id])
  await c.db.query("DELETE FROM meaning_vectors WHERE kind = 'entry' AND target_id = $1", [id])
  await c.db.query("DELETE FROM meaning_failures WHERE kind = 'entry' AND target_id = $1", [id])
  // Nor what was worked out from its words to find the entries that say the same.
  await c.db.query('DELETE FROM entry_bands WHERE entry_id = $1', [id])
  await c.db.query('DELETE FROM entry_sketches WHERE entry_id = $1', [id])
  await c.db.query('DELETE FROM entry_suspects WHERE a = $1 OR b = $1', [id])
  // A session it summed up closed with its title as the label: that label goes (the event stays).
  await c.db.query(
    `UPDATE events SET label = NULL
      WHERE kind = 'session.closed' AND target_id IN (SELECT id FROM sessions WHERE summary_entry_id = $1)`,
    [id],
  )
  // Of a Sleep it closed, what it left for a person goes too: it was said with it.
  const slept = await c.db.query(
    `UPDATE sleeps SET left_note = CASE WHEN left_note IS NOT NULL THEN '[purged]' END
      WHERE brain_id = $2 AND session_id IN (SELECT id FROM sessions WHERE summary_entry_id = $1) RETURNING id`,
    [id, brainId],
  )
  // The words of a cleanup that were also in this text, in any brain.
  await c.db.query("UPDATE cleanup_permits SET words = '[purged]' WHERE seen_in = $1", [id])
  // Its events, and the searches that found it (they carry the text searched).
  await c.db.query('DELETE FROM events WHERE target_id = $1 OR (brain_id = $2 AND $1 = ANY(result_ids))', [
    id,
    brainId,
  ])
  await c.db.query('DELETE FROM request_keys WHERE receipt::text LIKE $1', [`%${id}%`])
  await scrubUse(c.db, 'entry', id)
  await c.db.query('DELETE FROM entry_declarations WHERE entry_id = $1', [id])
  await audit(c.db, {
    at: now,
    actorId: c.who.accountId,
    credentialId: c.who.credential.id,
    action: 'entry.purge',
    brainId,
    target: id,
    outcome: 'ok',
    detail: why,
  })
  // The title that the summary of every Sleep has is not of its words.
  const said = (r: { title: string; content: string }): Text => [
    slept.length > 0 && Object.values(TITLES).includes(r.title) ? '' : r.title,
    r.content,
  ]
  return [...(before ? [before] : []), ...revisions].map(said)
}

// The memory of use of what was purged, an entry or a page with no words left (spec learning-memory C2, CA-C17): its
// evidence lines (and their notes), slots, guards, session marks, snapshot rows, «written by», every retrieval row (served
// but not shown included) and the declarations it is named in go, and its counts start again. The register is opened for
// one statement only, and closed again before anything else runs in the transaction.
export async function scrubUse(db: Db, kind: 'entry' | 'page', id: string): Promise<void> {
  await db.query("SET LOCAL rsc.purge = 'on'")
  await db.query('DELETE FROM evidence WHERE item_id = $1', [id])
  await db.query("SET LOCAL rsc.purge = 'off'")
  for (const t of USE) await db.query(`DELETE FROM ${t} WHERE item_id = $1`, [id])
  await db.query('DELETE FROM undone_sources WHERE entry_id = $1', [id])
  await db.query(
    'UPDATE entry_declarations SET used = array_remove(used, $1) WHERE used @> ARRAY[$1::text]',
    [id],
  )
  await db.query(
    `UPDATE ${kind === 'entry' ? 'entries' : 'pages'}
        SET ev_for = 1, ev_against = 1, ev_against_error = 1, ev_used = 0, ev_misleading = 0${kind === 'entry' ? ', undone_at = NULL' : ''}
      WHERE id = $1`,
    [id],
  )
}
const USE = [
  'evidence_slots',
  'evidence_guards',
  'session_marks',
  'session_items',
  'session_writes',
  'trail_items',
]

// The same for a whole brain, when it is deleted: these rows name it without a reference that would take them with it.
export async function scrubBrainUse(db: Db, brainId: string): Promise<void> {
  await db.query("SET LOCAL rsc.purge = 'on'")
  await db.query('DELETE FROM evidence WHERE brain_id = $1', [brainId])
  await db.query("SET LOCAL rsc.purge = 'off'")
  for (const t of USE) await db.query(`DELETE FROM ${t} WHERE brain_id = $1`, [brainId])
}

// Every misleading note of the brain, and every reason of a mark of its health, that quotes what was purged is emptied,
// as a wiki purge does (review round 2, G5): six words in a row of its text, or its whole title when long enough; never a
// shared word (round 3, H-2). The notes are gone through once for all the texts: a proposal can take thousands of
// corrections with it.
export async function emptyNotes(db: Db, brainId: string, texts: Text[]): Promise<void> {
  const quoted = quoter(texts)
  // Why a problem of the health was fine, now or before, and what an agent left for a person, and with
  // which words one allowed a cleanup; and what a proposal was returned with. They cannot be empty.
  for (const [table, column] of [
    ['wiki_health_ok', 'reason'],
    ['wiki_debates', 'reason'],
    ['cleanup_marks', 'reason'],
    ['wiki_health_ended', 'reason'],
    ['wiki_health_undone', 'comment'],
    ['wiki_cleanup', 'note'],
    ['sleeps', 'left_note'],
    ['cleanup_permits', 'words'],
    ['proposals', 'comment'],
  ] as const) {
    const at = (
      await db.query<{ at: string; said: string }>(
        `SELECT ctid::text AS at, ${column} AS said FROM ${table} WHERE brain_id = $1 AND ${column} <> ''`,
        [brainId],
      )
    )
      .filter((r) => quoted(r.said))
      .map((r) => r.at)
    if (at.length)
      await db.query(`UPDATE ${table} SET ${column} = '[purged]' WHERE ctid = ANY($1::tid[])`, [at])
  }
  const ids = (
    await db.query<{ id: string; note: string }>(
      "SELECT id, note FROM evidence WHERE brain_id = $1 AND note IS NOT NULL AND note <> ''",
      [brainId],
    )
  )
    .filter((r) => quoted(r.note))
    .map((r) => r.id)
  if (ids.length === 0) return
  await db.query("SET LOCAL rsc.purge = 'on'")
  await db.query("UPDATE evidence SET note = '' WHERE id = ANY($1::bigint[])", [ids])
  await db.query("SET LOCAL rsc.purge = 'off'")
}

export async function purgeEntry(
  ctx: Ctx,
  id: string,
  reason: string,
): Promise<{ entry: Entry; joined: boolean; backupsNote: string }> {
  await allow(ctx, 'entry.purge', {})
  const why = redact(reason.trim()).text
  if (!why || why.length > 500)
    throw invalid('Write why it is purged, in 1 to 500 characters.', 'Add the reason.')
  return ctx.db.tx(async (db) => {
    await asAdmin(db, ctx.who)
    const c = { ...ctx, db }
    const of = await db.one<{ brain_id: string }>('SELECT brain_id FROM entries WHERE id = $1', [id])
    if (!of) throw notFound('entry')
    // It writes in the proposals that cite it, so it takes the turn of the wiki (wiki/turn.ts).
    const brainId = of.brain_id
    await wikiTurn(db, brainId)
    await refuseInSleep(c, brainId, 'purge')
    const row = await db.one('SELECT * FROM entries WHERE id = $1 FOR UPDATE', [id])
    if (!row) throw notFound('entry')
    const joined = await joinAsAdmin(c, brainId, 'joined to purge an entry')
    if (row.state !== 'purged') await emptyNotes(db, brainId, await scrubEntry(c, id, why))
    const out = await db.one('SELECT * FROM entries WHERE id = $1', [id])
    return {
      entry: entryOf(out as Row),
      joined,
      backupsNote: 'Backups taken before this purge still hold the content until they rotate out.',
    }
  })
}
