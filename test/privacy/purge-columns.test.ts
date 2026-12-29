// Every column that can hold somebody's words, or an address, is reached by a purge, or is here with why it needs none
// (spec rsc-brain-sleep, round 2, E1). The columns are read from the database: whoever adds one says here which it is.
//
// By themselves: a column that points to a row of another table is an id, and one whose values the database lists is a word
// of ours.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { SCRUBBED } from '../../src/domain/wiki/purge.ts'
import { PAST } from '../../src/domain/wiki/purge-past.ts'
import { anywhere } from '../helpers/anywhere.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, sleepKit } from '../sleep/kit.ts'

const of = (table: string, columns: string, why: string): Record<string, string> =>
  Object.fromEntries(columns.split(/\s+/).map((c) => [`${table}.${c}`, why]))

// What the purge of a text of the wiki takes besides what it scrubs.
const WITH_IT: Record<string, string> = {
  ...of('pages', 'search', 'worked out by the database from the words of the page'),
  ...of('page_addresses', 'address', 'refused: text_in_address'),
  ...of('page_links', 'to_address', 'refused: text_in_address'),
  ...of('page_revisions', 'links', 'refused: text_in_address'),
  ...of('request_keys', 'receipt', 'its addresses, and all of those that name a purged entry'),
  ...of('meaning_vectors', 'text_hash vec', 'the vectors of the brain are deleted'),
  ...of('wiki_health_ok', 'titles', 'a digest of two titles: emptied when no revision has them'),
}
// What the purge of an entry takes (scrubEntry). The words of a Sleep, its summary, are an entry.
const WITH_AN_ENTRY: Record<string, string> = {
  ...of('entries', 'topic title content applies_to tags refs forgotten_reason', 'emptied'),
  ...of('entries', 'norm_hash near_hash search', 'worked out from its words: emptied with them'),
  ...of('entry_revisions', 'title content applies_to tags refs', 'deleted'),
  ...of('relations', 'reason', 'emptied'),
}

const ID = 'an id'
const CLIENT = 'the name of the program that called'
const KEY = 'the name of a key, which its owner gave it'
const REF = 'what a key is for, as whoever made it wrote it: it is of the key, and goes with it'
const SECRET = 'a digest or a secret'
const PEOPLE = 'of an account and not of a brain: changed or removed with it'
const OURS = 'a word of ours'
const HOUSE = 'of the installation: the administration writes it and changes it'
const WHY = 'why something was purged: the administration writes it knowing what goes'
const NONE: Record<string, string> = {
  ...of('accounts', 'email name confirmed_email emails_off', PEOPLE),
  ...of('accounts', 'password_hash totp_secret totp_pending', SECRET),
  ...of('audit', 'action', OURS),
  ...of('audit', 'actor_id credential_id brain_id', ID),
  ...of(
    'audit',
    'target detail',
    'who did what to which id, for the administration: no words of a page or an entry',
  ),
  ...of(
    'brains',
    'slug name description purpose imported_from',
    'what a brain is called and is for: its curators change it',
  ),
  ...of('brains', 'pending_curator_email', PEOPLE),
  ...of('cleanup_lists', 'key_id', ID),
  ...of('cleanup_lists', 'items asked_for', 'ids, with the revision of each page, and digests'),
  ...of('cleanup_lists', 'shown', 'ids, each with a digest and numbers'),
  ...of('cleanup_lists', 'state_hash', SECRET),
  ...of('cleanup_permits', 'key_id seen_in list_id', ID),
  ...of('cleanup_permits', 'request', 'a digest of ids'),
  ...of('cleanup_permit_items', 'target_id', ID),
  ...of('cleanup_permit_items', 'version', 'a digest'),
  ...of('cleanup_permit_items', 'older', 'numbers of parts'),
  ...of('cleanup_permit_items', 'pages', 'pages by their ids, with the revision of each, and digests'),
  ...of('credentials', 'name', KEY),
  ...of('credentials', 'secret_hash last4', SECRET),
  ...of('credentials', 'brain_ids read_brain_ids', ID),
  ...of('credentials', 'ref agent run_ref', REF),
  ...of('credentials', 'last_client', CLIENT),
  ...of('entries', 'stamped_ref', REF),
  ...of('entries', 'client', CLIENT),
  ...of('entries', 'purged_reason', WHY),
  ...of('entry_declarations', 'account_id credential_id session_id used', ID),
  ...of('entry_revisions', 'type', OURS),
  ...of('entry_revisions', 'stamped_ref', REF),
  ...of('entry_revisions', 'session_id', ID),
  ...of('events', 'kind', OURS),
  ...of('events', 'account_id credential_id target_id result_ids', ID),
  ...of('events', 'ref', REF),
  ...of('events', 'client', CLIENT),
  ...of('evidence', 'brain_id item_id evidence_key session_id account_id credential_id', ID),
  ...of('evidence', 'cause', 'the change, or the line, it comes from: an id'),
  ...of('evidence_guards', 'evidence_key item_id brain_id', ID),
  ...of('evidence_slots', 'account_id item_id brain_id', ID),
  ...of('installation', 'name public_url mail logo logo_type logo_sha256 factory_url mail_server_by', HOUSE),
  ...of('invitations', 'email', PEOPLE),
  ...of('invitations', 'token_hash', SECRET),
  ...of('invitations', 'grants admin_by create_by left_out', 'brains and roles, by their ids'),
  ...of('login_brakes', 'email', PEOPLE),
  ...of('mail_log', 'to_addr', PEOPLE),
  ...of('mail_log', 'kind', OURS),
  ...of('mail_log', 'error', 'what the mail server answered'),
  ...of('meaning_failures', 'kind', OURS),
  ...of('meaning_failures', 'target_id', ID),
  ...of(
    'meaning_settings',
    'provider model openai_key openai_key_last4 ollama_url destination off_reason',
    HOUSE,
  ),
  ...of('meaning_vectors', 'target_id', ID),
  ...of('meaning_vectors', 'provider model', HOUSE),
  ...of('notices', 'kind', OURS),
  ...of(
    'notices',
    'text',
    'what we tell an account of its keys, its brains and its members: names, and nothing of a page',
  ),
  ...of('oauth_clients', 'client_id name redirect_uris', CLIENT),
  ...of('oauth_codes', 'code_hash challenge', SECRET),
  ...of('oauth_codes', 'brain_ids', ID),
  ...of('oauth_codes', 'redirect_uri resource', CLIENT),
  ...of('oauth_grants', 'client_name redirect_host', CLIENT),
  ...of('oauth_grants', 'brain_ids', ID),
  ...of('oauth_grants', 'refresh_hash', SECRET),
  ...of('oauth_used_refresh', 'hash', SECRET),
  ...of('page_revisions', 'type status', OURS),
  ...of('page_revisions', 'credential_id', ID),
  ...of('pages', 'agent_reviewed_key', KEY),
  ...of('password_resets', 'token_hash', SECRET),
  ...of('proposal_ops', 'applied_page', ID),
  ...of('proposals', 'credential_id collected', ID),
  ...of('repo_links', 'url_key', 'the repository a brain is of: its curators take it off'),
  ...of('request_keys', 'key request_hash', SECRET),
  ...of('session_items', 'session_id item_id brain_id', ID),
  ...of('session_items', 'item_type', OURS),
  ...of('session_marks', 'evidence_key item_id brain_id', ID),
  ...of('session_writes', 'brain_id evidence_key item_id', ID),
  ...of(
    'sessions',
    'purpose',
    'what an agent wrote that it was going to do, which may be anything: no purge goes through it, as in v0.23.0, and only its copy in the activity is scrubbed. That of a Sleep is always the same',
  ),
  ...of('sessions', 'ref run_ref', REF),
  ...of('sessions', 'client', CLIENT),
  ...of('sessions', 'evidence_key', ID),
  ...of('sleep_state', 'seen', 'ids with their revision, and problems as digests'),
  ...of('sleep_state', 'due_why', 'how many of each'),
  ...of('sleeps', 'credential_id key_id page_ids', ID),
  ...of('sleeps', 'key_name', KEY),
  ...of('sleeps', 'shown', 'ids with their revision, and problems as digests'),
  ...of('trail', 'account_id credential_id result_ids session_id', ID),
  ...of('trail', 'ref', REF),
  ...of('trail_counts', 'target_id', ID),
  ...of('trail_items', 'brain_id account_id session_id item_id', ID),
  ...of('trail_items', 'item_type', OURS),
  ...of('wiki_change_parts', 'status_before status_after', OURS),
  ...of('wiki_change_parts', 'superseded_by_before superseded_by_after sources_added', ID),
  ...of('wiki_change_parts', 'links_in_before links_in_after', 'pages by their ids, and the kind of link'),
  ...of('wiki_changes', 'credential_id session_id correction_id', ID),
  ...of('wiki_changes', 'key_name agent_reviewed_key', KEY),
  ...of('wiki_changes', 'ref', REF),
  ...of('wiki_cleanup', 'key_name', KEY),
  ...of('wiki_cleanup', 'left_keys', 'problems, as digests'),
  ...of('wiki_debates', 'key_name', KEY),
  ...of('cleanup_marks', 'key_name', KEY),
  ...of('wiki_health_ended', 'kind', OURS),
  ...of('wiki_health_ended', 'key_name ended_key', KEY),
  ...of('wiki_health_ok', 'key_name', KEY),
  ...of('wiki_health_shown', 'keys', 'problems, as digests'),
  ...of('wiki_health_undone', 'kind', OURS),
  ...of('wiki_log', 'credential_id change_id', ID),
  ...of('wiki_log', 'key_name', KEY),
  ...of('wiki_settings', 'entry_lifetimes', 'days, by type of entry'),
  ...of('wiki_writers', 'key_id', ID),
}

const LISTS = {
  'scrubbed (purge.ts)': SCRUBBED,
  'past addresses (purge-past.ts)': PAST.map((c) => `${c.table}.${c.column}`),
  'taken with it': Object.keys(WITH_IT),
  'taken with an entry': Object.keys(WITH_AN_ENTRY),
  'needs none': Object.keys(NONE),
}

// How the database writes that a column is one of some words, and nothing else: with an «or» after it, it could be any.
const ONE_OF_OURS = `"? = ANY \\(ARRAY\\[('[^']*'::text(, )?)+\\]\\)\\)\\)$`

// All that is not a number, a date or a yes or no.
const columns = (db: Db) =>
  db.query<{ name: string; known: boolean }>(
    `SELECT c.relname || '.' || a.attname AS name,
            a.attname = 'id'
            OR EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY(k.conkey))
            OR EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'c' AND k.conkey = ARRAY[a.attnum]
                          AND pg_get_constraintdef(k.oid) ~ ('^CHECK \\(\\("?' || a.attname || $1)) AS known
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid JOIN pg_type y ON y.oid = a.atttypid
      WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
        AND y.typcategory NOT IN ('N', 'B', 'D') ORDER BY 1`,
    [ONE_OF_OURS],
  )
const forgotten = async (db: Db): Promise<string[]> => {
  const said = new Set(Object.values(LISTS).flat())
  return (await columns(db)).filter((c) => !c.known && !said.has(c.name)).map((c) => c.name)
}

const kit = sleepKit()
const { ok, create, edit, cole, cora } = kit

describe('every column with words is reached by a purge, or says why not', { skip: skipPg }, () => {
  let w: World
  let boss: string
  let b: B
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
    b = await kit.brain()
  })
  after(async () => w?.close())

  it('none is forgotten, none is said twice, and none of those said is gone', async () => {
    assert.deepEqual(
      await forgotten(w.db),
      [],
      'Reach these columns in a purge (TARGETS in purge.ts, PAST in purge-past.ts, scrubEntry in curation.ts), or say in this file why they need none.',
    )
    const said = Object.values(LISTS).flat()
    assert.deepEqual(
      said.filter((c, i) => said.indexOf(c) !== i),
      [],
    )
    const there = new Set((await columns(w.db)).map((c) => c.name))
    assert.deepEqual(
      said.filter((c) => !there.has(c)),
      [],
    )
  })

  it('a column that somebody adds, of text or of JSON, is told until it is here', async () => {
    for (const type of ['text', 'jsonb', 'text[]', 'varchar(9)', 'json', 'bytea'])
      await assert.rejects(
        w.db.tx(async (db) => {
          await db.query(`ALTER TABLE sleeps ADD COLUMN said_too ${type}`)
          assert.deepEqual(await forgotten(db), ['sleeps.said_too'], type)
          throw new Error('not kept')
        }),
        /not kept/,
      )
  })

  it('one of some words of ours is known by itself, and is not when it may be any other too', async () => {
    for (const [check, told] of [
      ["said_too IN ('one', 'two')", []],
      ["said_too IN ('one', 'two') OR length(said_too) > 9", ['sleeps.said_too']],
      ["said_too IN ('one', 'two') OR said_too LIKE 'x%'", ['sleeps.said_too']],
    ] as const)
      await assert.rejects(
        w.db.tx(async (db) => {
          await db.query(`ALTER TABLE sleeps ADD COLUMN said_too text CHECK (${check})`)
          assert.deepEqual(await forgotten(db), told, check)
          throw new Error('not kept')
        }),
        /not kept/,
      )
  })

  // One brain with a row in each table that the purge goes through.
  const filled = async () => {
    const { byHand, propose, open, done } = kit
    await kit.letWrite(b, cole.key)
    await byHand(b, create('a', { body: 'See [[nowhere]].', tags: ['x'] }))
    await byHand(b, create('z', { links: [{ kind: 'contradicts', to: 'a' }] }))
    const { sleep } = await open(b, cole.key)
    const gone = ok(await kit.write(b, cole.key, [create('gone')])) as { undo: string }
    ok(await propose(b, cole.key, [edit('a', 1, 'See nobody.')]))
    ok(await kit.undoChange(gone.undo, cole.key))
    await done(sleep.id, cole.key, { left: 'Nothing.' })
    const e = await kit.entry(b, cole.key, 'One')
    const [page, other] = (await w.db.query('SELECT id FROM pages ORDER BY id')).map((r) => String(r.id))
    const at = [b.id, page, cora.id, w.clock()]
    await w.db.query(
      `INSERT INTO wiki_health_ok (brain_id, kind, page_id, to_address, chars, reason, marked_by, marked_at, covers)
       VALUES ($1, 'broken', $2, 'x', 1, 'x', $3, $4, $4)`,
      at,
    )
    await w.db.query(
      `INSERT INTO wiki_health_ended (brain_id, kind, page_id, to_address, reason, marked_by, marked_at, why, ended_at)
       VALUES ($1, 'broken', $2, 'x', 'x', $3, $4, 'unmarked', $4)`,
      at,
    )
    await w.db.query(
      `INSERT INTO wiki_health_undone (brain_id, kind, page_id, to_address, undone_by, undone_at) VALUES ($1, 'broken', $2, 'x', $3, $4)`,
      at,
    )
    await w.db.query(
      'INSERT INTO wiki_debates (brain_id, page_a, page_b, acknowledged_by, acknowledged_at) VALUES ($1, $2, $5, $3, $4)',
      [...at, other],
    )
    await w.db.query(
      `INSERT INTO cleanup_marks (brain_id, change_id, gone, goes, page_a, page_b, acknowledged_by, acknowledged_at, reason)
       VALUES ($1, $6, true, 0, $2, $5, $3, $4, 'x')`,
      [...at, other, gone.undo],
    )
    await w.db.query(
      `INSERT INTO wiki_cleanup (brain_id, looked_at, looked_by, note) VALUES ($1, $3, $2, 'x')
       ON CONFLICT (brain_id) DO UPDATE SET looked_at = $3, looked_by = $2, note = 'x'`,
      [b.id, cora.id, w.clock()],
    )
    await w.db.query(
      `INSERT INTO cleanup_permits (id, brain_id, sleep_id, account_id, key_id, at, purges, how, scope, words, list_id, request)
       VALUES ('prm_1', $1, $2, $3, 'x', $4, 0, 'told', 'all', 'x', 'lst_x', 'r')`,
      [b.id, sleep.id, cora.id, w.clock()],
    )
    await w.db.query('INSERT INTO wiki_settings (brain_id) VALUES ($1) ON CONFLICT DO NOTHING', [b.id])
    await w.db.query(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, note, cause, at)
       VALUES ($1, 'entry', $2, 'misleading', 'against', 1, 'k', $3, $4::date, 'x', 'rate', $4)`,
      [b.id, e, cole.id, w.clock()],
    )
    ok(await w.call(cole.key, 'GET', `/v1/search?brains=${b.slug}&q=harbour`))
  }
  // How a word is written in a column, by what the column holds.
  const written = (column: string, type: string, word: string): unknown => {
    const kind = PAST.find((c) => `${c.table}.${c.column}` === column)?.holds
    const address = `people/${word}`
    if (kind === 'address') return address
    if (kind === 'array') return ['a', address]
    if (kind === 'json') return JSON.stringify(['a', address])
    if (kind === 'links')
      return JSON.stringify(
        column.endsWith('before') ? [{ kind: 'mentions', address }] : [`mentions @${address}`],
      )
    if (column === 'proposal_ops.op') return JSON.stringify({ op: 'edit', address: 'a', body: word })
    if (column === 'page_revisions.sources') return JSON.stringify([{ url: `https://example.com/${word}` }])
    return type === 'ARRAY' ? [word] : word
  }

  it('each of those the purge of a wiki goes through is left without the word that was in it', async () => {
    await filled()
    const all = [...SCRUBBED, ...LISTS['past addresses (purge-past.ts)']]
    for (const [i, name] of all.entries()) {
      const [table, column] = name.split('.') as [string, string]
      const word = `zorbelina${i}x`
      const type = await w.db.one<{ t: string }>(
        'SELECT data_type AS t FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
        [table, column],
      )
      // The page that is no more, whose address is of nobody: the others have one that a purge refuses.
      const row = table === 'pages' ? "WHERE status = 'retired'" : ''
      const many = await w.db.tx(async (db) => {
        // By hand, whatever the triggers say of it.
        await db.query("SET LOCAL session_replication_role = 'replica'")
        return db.query(
          `UPDATE ${table} SET ${column} = $1 WHERE ctid = (SELECT max(ctid) FROM ${table} ${row}) RETURNING 1`,
          [written(name, String(type?.t), word)],
        )
      })
      assert.equal(many.length, 1, `a row in ${table}`)
      assert.ok((await anywhere(w.db, word)).includes(name), name)
      await kit.byHand(b, create(`s/${i}`, { body: `It says ${word}.` }))
      ok(
        await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
          address: `s/${i}`,
          revision: 1,
          text: [word],
          reason: 'Private.',
        }),
      )
      assert.deepEqual(await anywhere(w.db, word), [], name)
    }
  })

  it('each of those the purge of an entry takes is left without its words', async () => {
    const word = 'quimbolet'
    const says: Json = {
      content: `The ${word} is here.`,
      tags: [word],
      refs: [word],
      appliesTo: word,
      topic: `about/${word}`,
      type: 'preference',
    }
    const id = await kit.entry(b, cole.key, `Of ${word}`, says)
    const other = await kit.entry(b, cole.key, 'Another')
    ok(await kit.relate(b, cole.key, other, id, { reason: `About ${word}.` }))
    ok(await w.callWeb(cora.web, 'POST', `/v1/entries/${id}/forget`, { reason: `No ${word}.` }))
    const there = await anywhere(w.db, word)
    const named = Object.keys(WITH_AN_ENTRY).filter((c) => !/_hash$/.test(c))
    assert.deepEqual(
      named.filter((c) => !there.includes(c)),
      [],
    )
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' }))
    assert.deepEqual(await anywhere(w.db, word), [])
    const row = await w.db.one('SELECT norm_hash, near_hash FROM entries WHERE id = $1', [id])
    assert.deepEqual(row, { norm_hash: '', near_hash: null })
  })
})
