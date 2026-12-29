// A curator changes the wiki by hand, in the web, without a proposal (spec B2 «Editar a mano»): the
// same operations, checked the same way, written by the same applier, so history and log show it like
// an approved proposal. An edit goes against a revision: if the page moved on, nothing is saved and the
// current version comes back (CA10). Also the curator's settings: the compile guide and the map intro.
import { conflict, invalid } from '../../core/errors.ts'
import { redact } from '../../privacy/redact.ts'
import { allow, type Ctx, inBrain } from '../context.ts'
import { DEFAULT_LIFETIMES, type Lifetimes, lifetimesOf } from '../lapse.ts'
import { lockMeaning } from '../meaning.ts'
import { applyOps, type Revised } from './apply.ts'
import { holdSetting } from './cleanup-list.ts'
import { type Problem, readOp } from './model.ts'
import { DEFAULT_GUIDE, getPage, type PageReading, settingsOf, type WikiSettings } from './pages.ts'
import { problemsOf } from './proposals.ts'
import { webOnly } from './review.ts'
import { inTurn } from './turn.ts'

export async function directChange(
  ctx: Ctx,
  slug: string,
  raw: unknown,
): Promise<{ revised: Revised[]; page: PageReading | null }> {
  const problems: Problem[] = []
  const op = readOp(raw, 0, problems)
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      webOnly(c)
      await allow(c, 'wiki.decide', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    })
    if (op) problems.push(...(await problemsOf(db, brain.id, [op], [], false)))
    if (!op || problems.length > 0) {
      const err = invalid('The change has problems; nothing was saved.', 'Fix each one listed in "problems".')
      err.problems = problems
      throw err
    }
    if (op.op === 'edit') {
      const now = await db.one(
        'SELECT p.revision FROM page_addresses a JOIN pages p ON p.id = a.page_id WHERE a.brain_id = $1 AND a.address = $2',
        [brain.id, op.address],
      )
      if (now && Number(now.revision) !== op.baseRevision) {
        const err = conflict(
          'page_changed',
          `"${op.address}" changed since revision ${op.baseRevision}; it is at ${now.revision}. Nothing was saved.`,
          'Apply your change to the current version (in "current") and save it with its revision.',
        )
        err.current = await getPage(c, slug, op.address)
        throw err
      }
    }
    const verb =
      op.op === 'revert'
        ? `Back to revision ${op.toRevision}`
        : op.op === 'status'
          ? `Direct status → ${op.status}`
          : `Direct ${op.op}`
    const { revised } = await applyOps(c, db, brain.id, [{ op }], {
      kind: op.op === 'revert' ? 'revert' : 'direct',
      summary: `${verb}: ${op.address}`,
      reason: op.reason,
    })
    const last = revised.at(-1)
    return { revised, page: last ? await getPage(c, slug, last.address) : null }
  })
}

export type SettingsInput = {
  // What each field was when the person read it (G11, per-field compare-and-set): a save of a field
  // someone changed since is refused with what is there now, so two curators editing at once never
  // overwrite each other unseen; fields not sent are never touched. Left out, a save goes as before.
  base?: Partial<Record<SettingsField, unknown>>
  guide?: string | null
  mapIntro?: string
  usageNote?: string
  meaningExcluded?: boolean
  staleDays?: number
  longChars?: number
  maintenanceEvery?: number
  // Some types, each days or null for never (spec learning-memory B2); the others keep what they have.
  entryLifetimes?: Partial<Lifetimes>
  // Sleep (spec rsc-brain-sleep): on or off, every how many hours, and with how many entries.
  sleepEnabled?: boolean
  sleepHours?: number
  sleepEntries?: number
  // Whether a curator's agent may clean what is blocked when they say so (spec rsc-brain-cleanup-with-permission).
  cleanupEnabled?: boolean
  // Only «auto», which it always is (spec rsc-brain-trust-valid-keys, D8).
  writeMode?: string
}

// The fields a person edits (not the count of approvals, which moves by itself).
export const SETTINGS_FIELDS = [
  'guide',
  'mapIntro',
  'usageNote',
  'meaningExcluded',
  'staleDays',
  'longChars',
  'maintenanceEvery',
  'entryLifetimes',
  'sleepEnabled',
  'sleepHours',
  'sleepEntries',
  'cleanupEnabled',
  'writeMode',
] as const
export type SettingsField = (typeof SETTINGS_FIELDS)[number]

// The settings as the brain's settings screen reads them (G11): the default texts beside the current ones.
export type SettingsView = WikiSettings & {
  guideDefault: string
  usageNoteDefault: string
  entryLifetimesDefault: Lifetimes
}
export const USAGE_NOTE_DEFAULT = ''

export function settingsView(s: WikiSettings): SettingsView {
  return {
    ...s,
    guideDefault: DEFAULT_GUIDE,
    usageNoteDefault: USAGE_NOTE_DEFAULT,
    entryLifetimesDefault: { ...DEFAULT_LIFETIMES },
  }
}

// A field as stored and compared: the guide is null while it is the default; the lifetimes, type by type.
const lifetimesKey = (l: unknown) => JSON.stringify(lifetimesOf(l))
const stored = (s: WikiSettings, f: SettingsField): unknown =>
  f === 'guide'
    ? s.customGuide
      ? s.guide
      : null
    : f === 'entryLifetimes'
      ? lifetimesKey(s.entryLifetimes)
      : s[f]
const baseValue = (f: SettingsField, v: unknown) => (f === 'entryLifetimes' ? lifetimesKey(v) : v)

// Any member reads them: the guide and the note already reach every member's agents.
export async function getWikiSettings(ctx: Ctx, slug: string): Promise<SettingsView> {
  const { brain } = await inBrain(ctx, { slug })
  return settingsView(await settingsOf(ctx.db, brain.id))
}

export async function setWikiSettings(
  ctx: Ctx,
  slug: string,
  s: SettingsInput,
): Promise<SettingsView & { unchanged?: true }> {
  let guide = s.guide === undefined || s.guide === null ? s.guide : redact(s.guide.trim()).text
  // The default text itself is the default: stored as null, so the brain follows it as it improves.
  if (typeof guide === 'string' && guide === DEFAULT_GUIDE.trim()) guide = null
  const mapIntro = s.mapIntro === undefined ? undefined : redact(s.mapIntro.trim()).text
  const usageNote = s.usageNote === undefined ? undefined : redact(s.usageNote.trim()).text
  if (guide !== undefined && guide !== null && (!guide || guide.length > 20_000)) {
    throw invalid(
      'The guide has 1 to 20 000 characters.',
      'Shorten it, or send null to go back to the default.',
    )
  }
  if (mapIntro !== undefined && mapIntro.length > 4000)
    throw invalid('The map intro has at most 4 000 characters.', 'Shorten it.')
  // The note that opens every start-up context of the brain (spec B3).
  if (usageNote !== undefined && usageNote.length > 2000)
    throw invalid('The usage note has at most 2 000 characters.', 'Shorten it.')
  const range = (v: number | undefined, name: string, min: number, max: number) => {
    if (v !== undefined && (!Number.isSafeInteger(v) || v < min || v > max)) {
      throw invalid(`"${name}" goes from ${min} to ${max}.`, `Fix "${name}".`)
    }
  }
  range(s.staleDays, 'staleDays', 1, 3650)
  range(s.longChars, 'longChars', 1000, 100_000)
  range(s.maintenanceEvery, 'maintenanceEvery', 1, 1000)
  range(s.sleepHours, 'sleepHours', 1, 720)
  range(s.sleepEntries, 'sleepEntries', 1, 1000)
  if (s.writeMode !== undefined && s.writeMode !== 'auto')
    throw invalid(
      '"writeMode" is always "auto": what an agent changes applies at once, with undo. "ask_first" is gone.',
      'To make the changes to a page wait for a curator, protect the page. Leave "writeMode" out.',
    )
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug }, 'share')
    webOnly(c)
    await allow(c, 'wiki.decide', { role, brainStatus: brain.status }, brain.id)
    // It waits for a write that a cleanup is doing, and the next one finds it as it is left.
    if (s.cleanupEnabled !== undefined) await holdSetting(db, brain.id)
    await db.query('INSERT INTO wiki_settings (brain_id) VALUES ($1) ON CONFLICT (brain_id) DO NOTHING', [
      brain.id,
    ])
    if (s.base) {
      // Saves of this brain's settings take turns from here, so two on the same value cannot both pass.
      await db.query('SELECT 1 FROM wiki_settings WHERE brain_id = $1 FOR UPDATE', [brain.id])
      const now = await settingsOf(db, brain.id)
      const moved = (Object.keys(s.base) as SettingsField[]).filter(
        (f) => stored(now, f) !== baseValue(f, s.base?.[f]),
      )
      if (moved.length) {
        const e = conflict(
          'settings_changed',
          `Someone changed ${moved.join(', ')} of "${slug}" since you read ${moved.length === 1 ? 'it' : 'them'}.`,
          'Read the current values in "current", then save your change again on top of them.',
        )
        e.current = settingsView(now)
        throw e
      }
    }
    const sets: string[] = []
    const values: unknown[] = [brain.id]
    const set = (col: string, v: unknown) => {
      if (v === undefined) return
      values.push(v)
      sets.push(`${col} = $${values.length}`)
    }
    set('guide', guide)
    set('map_intro', mapIntro)
    set('usage_note', usageNote)
    set('meaning_excluded', s.meaningExcluded)
    set('stale_days', s.staleDays)
    set('long_chars', s.longChars)
    set('maintenance_every', s.maintenanceEvery)
    set('sleep_enabled', s.sleepEnabled)
    set('sleep_hours', s.sleepHours)
    set('sleep_entries', s.sleepEntries)
    set('cleanup_enabled', s.cleanupEnabled)
    set('write_mode', s.writeMode)
    // The types sent replace their value; the others keep theirs.
    if (s.entryLifetimes !== undefined) {
      values.push(JSON.stringify(s.entryLifetimes))
      sets.push(`entry_lifetimes = entry_lifetimes || $${values.length}::jsonb`)
    }
    // Only a base: the person changed nothing, and asks whether what they see is still what is there.
    if (sets.length === 0 && s.base)
      return { ...settingsView(await settingsOf(db, brain.id)), unchanged: true }
    if (sets.length === 0)
      throw invalid(
        'Nothing to change.',
        'Send guide, mapIntro, usageNote, meaningExcluded, staleDays, longChars, maintenanceEvery, entryLifetimes, sleepEnabled, sleepHours, sleepEntries or cleanupEnabled.',
      )
    // Waits for any vector being stored for this brain, so none lands after the exclusion.
    if (s.meaningExcluded !== undefined) await lockMeaning(db, brain.id)
    await db.query(`UPDATE wiki_settings SET ${sets.join(', ')} WHERE brain_id = $1`, values)
    // Excluding a brain from meaning search deletes its vectors now; nothing more of it is sent (CA8).
    if (s.meaningExcluded === true)
      await db.query('DELETE FROM meaning_vectors WHERE brain_id = $1', [brain.id])
    return settingsView(await settingsOf(db, brain.id))
  })
}

// The curator asked for a maintenance proposal: the count of approvals starts again.
export async function maintenanceAsked(ctx: Ctx, slug: string): Promise<WikiSettings> {
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain, role } = await inBrain(c, { slug }, 'share')
    webOnly(c)
    await allow(c, 'wiki.decide', { role, brainStatus: brain.status }, brain.id)
    await db.query(
      `INSERT INTO wiki_settings (brain_id, approvals_since) VALUES ($1, 0)
       ON CONFLICT (brain_id) DO UPDATE SET approvals_since = 0`,
      [brain.id],
    )
    return settingsOf(db, brain.id)
  })
}
