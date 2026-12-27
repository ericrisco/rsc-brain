// Deciding on proposals and editing pages by hand: the same routes for everyone. Editing by hand is a person's
// web session's (spec B2 clarifications). Deciding is too, or a key's that a curator let write to the wiki (spec
// v0.7); any other key, even a curator's token, is told that approval happens in the web (B2 CA9) and the wiki does
// not change.

import { invalid } from '../../core/errors.ts'
import { readLifetimes } from '../../domain/lapse.ts'
import { limitOf } from '../../domain/listing.ts'
import { CHANGE_STATES, type ChangeState, getChange, listChanges } from '../../domain/wiki/changes.ts'
import { setDebate } from '../../domain/wiki/debates.ts'
import { approveProposal, returnProposal, reviewProposal } from '../../domain/wiki/decide.ts'
import {
  directChange,
  getWikiSettings,
  maintenanceAsked,
  SETTINGS_FIELDS,
  type SettingsField,
  setWikiSettings,
} from '../../domain/wiki/direct.ts'
import { setProtection } from '../../domain/wiki/protect.ts'
import { purgePageRevisions, purgeProposal } from '../../domain/wiki/purge.ts'
import { compactReview } from '../../domain/wiki/review.ts'
import { undoChange } from '../../domain/wiki/undo.ts'
import { chunkedReply } from '../chunked-reply.ts'
import { bool, compact, int, type Obj, obj, oneOf, reqStr, str, strList } from '../input.ts'
import { type Route, route } from '../router.ts'
import { inTurn } from '../turns.ts'
import { ctxIn, ctxOf } from './brains.ts'

function indices(b: Obj, key: string): number[] | undefined {
  const v = b[key]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0)) {
    throw invalid(`"${key}" is a list of operation numbers.`, `Send "${key}" as [0, 2, …].`)
  }
  return v as number[]
}

const q = (v: string | null) => (v === null || v === '' ? undefined : v)

// «since» of the list of changes: a date and time (ISO 8601).
function sinceOf(v: string | null): string | undefined {
  if (v === null || v === '') return undefined
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(v) || Number.isNaN(Date.parse(v)))
    throw invalid('"since" is a date and time, such as 2026-11-25T00:00:00Z.', 'Fix "since".')
  return new Date(v).toISOString()
}

export const decideRoutes: Route[] = [
  // The changes of a wiki (spec learning-memory A2; spec rsc-brain-trust-valid-keys), the newest first; and one of them.
  route('GET /v1/brains/:slug/wiki/changes', async (r) => {
    // The moment before it was read.
    const asOf = ctxOf(r).clock().toISOString()
    const page = await listChanges(
      ctxOf(r),
      r.params.slug as string,
      compact({
        state: oneOf({ state: q(r.query.get('state')) }, 'state', [...CHANGE_STATES, 'all']) as
          | ChangeState
          | 'all'
          | undefined,
        cursor: q(r.query.get('cursor')),
        limit: limitOf(r.query.get('limit')),
        since: sinceOf(r.query.get('since')),
      }),
    )
    return { body: { ...page, asOf } }
  }),
  // Whole, or in parts when it is longer than an answer.
  route('GET /v1/wiki/changes/:id', async (r) => ({
    body: chunkedReply(
      'change',
      await getChange(ctxOf(r), r.params.id as string),
      r.query,
      r.viaMcp === true,
    ),
  })),
  // Undo (spec learning-memory A2): whole or by parts, with a comment that teaches, over a conflict only when told.
  route('POST /v1/wiki/changes/:id/undo', async (r) => {
    const b = obj(r.body)
    return {
      // It waits, with a connection, for whoever undoes a whole Sleep: in the turn of the caller, as that (turns.ts).
      body: await inTurn(r, () =>
        undoChange(
          ctxIn(r, b),
          r.params.id as string,
          compact({
            parts: indices(b, 'parts'),
            comment: str(b, 'comment'),
            overwrite: strList(b, 'overwrite'),
            requestKey: str(b, 'requestKey', { max: 200 }),
          }),
        ),
      ),
    }
  }),
  route('GET /v1/proposals/:id/review', async (r) => {
    // The web reads the whole pages; an agent asks for the compact view (diffs and changed fields).
    const view = r.query.get('view') ?? 'full'
    if (view !== 'full' && view !== 'compact')
      throw invalid('"view" is "full" or "compact".', 'Leave it out for the whole review.')
    const review = await reviewProposal(ctxOf(r), r.params.id as string)
    return {
      body: chunkedReply('review', view === 'compact' ? compactReview(review) : review, r.query, true),
    }
  }),
  route('POST /v1/proposals/:id/approve', async (r) => {
    const b = obj(r.body)
    const corrections = b.corrections
    if (
      corrections !== undefined &&
      (typeof corrections !== 'object' || corrections === null || Array.isArray(corrections))
    ) {
      throw invalid('"corrections" maps an operation number to its corrected operation.', 'Send {"2": {…}}.')
    }
    return {
      body: await approveProposal(
        ctxIn(r, b),
        r.params.id as string,
        compact({
          fingerprint: reqStr(b, 'fingerprint', 64),
          approve: indices(b, 'approve'),
          comment: str(b, 'comment'),
          corrections: corrections as Record<string, unknown> | undefined,
          baseReviewed: indices(b, 'baseReviewed'),
          requestKey: str(b, 'requestKey', { max: 200 }),
        }),
      ),
    }
  }),
  route('POST /v1/proposals/:id/return', async (r) => {
    const b = obj(r.body)
    return {
      body: await returnProposal(
        ctxIn(r, b),
        r.params.id as string,
        compact({
          fingerprint: reqStr(b, 'fingerprint', 64),
          comment: reqStr(b, 'comment'),
          requestKey: str(b, 'requestKey', { max: 200 }),
        }),
      ),
    }
  }),
  // Editing a page by hand is the web's (direct edits arrive with the web session).
  // A curator's edit by hand: the page's address in the path, the changed fields and the revision read.
  route('PATCH /v1/brains/:slug/pages/*address', async (r) => {
    const b = obj(r.body)
    return {
      body: await directChange(ctxOf(r), r.params.slug as string, {
        ...b,
        op: 'edit',
        address: r.params.address,
        reason: typeof b.reason === 'string' ? b.reason : 'direct edit',
      }),
    }
  }),
  route('POST /v1/brains/:slug/wiki/changes', async (r) => {
    const b = obj(r.body)
    return {
      status: 201,
      body: await directChange(ctxOf(r), r.params.slug as string, {
        ...b,
        reason: typeof b.reason === 'string' ? b.reason : 'direct edit',
      }),
    }
  }),
  route('GET /v1/brains/:slug/wiki/settings', async (r) => ({
    body: await getWikiSettings(ctxOf(r), r.params.slug as string),
  })),
  route('PUT /v1/brains/:slug/wiki/settings', async (r) => {
    const b = obj(r.body)
    const guide = b.guide
    if (guide !== undefined && guide !== null && typeof guide !== 'string') {
      throw invalid('"guide" is text, or null for the default.', 'Fix "guide".')
    }
    const base = baseOf(b.base)
    return {
      body: await setWikiSettings(
        ctxOf(r),
        r.params.slug as string,
        compact({
          base,
          guide: guide as string | null | undefined,
          mapIntro: str(b, 'mapIntro'),
          usageNote: str(b, 'usageNote'),
          meaningExcluded: bool(b, 'meaningExcluded'),
          staleDays: int(b, 'staleDays'),
          longChars: int(b, 'longChars'),
          maintenanceEvery: int(b, 'maintenanceEvery'),
          entryLifetimes: b.entryLifetimes === undefined ? undefined : readLifetimes(b.entryLifetimes),
          sleepEnabled: bool(b, 'sleepEnabled'),
          sleepHours: int(b, 'sleepHours'),
          sleepEntries: int(b, 'sleepEntries'),
          cleanupEnabled: bool(b, 'cleanupEnabled'),
          writeMode: str(b, 'writeMode'),
        }),
      ),
    }
  }),
  // Spec learning-memory A3: a curator, in the web, protects a page or takes the protection off.
  route('PUT /v1/brains/:slug/protection/*address', async (r) => {
    const b = obj(r.body)
    if (typeof b.protected !== 'boolean')
      throw invalid(
        '"protected" is true or false.',
        'Send "protected": true to protect the page, false to unprotect it.',
      )
    return {
      body: await setProtection(ctxOf(r), r.params.slug as string, r.params.address as string, b.protected),
    }
  }),
  route('POST /v1/brains/:slug/wiki/maintenance-asked', async (r) => ({
    body: await maintenanceAsked(ctxOf(r), r.params.slug as string),
  })),
  // A contradiction between two pages on purpose: a curator, in the web, marks it as a known debate (or unmarks it).
  route('PUT /v1/brains/:slug/wiki/debates', async (r) => {
    const b = obj(r.body)
    if (typeof b.known !== 'boolean')
      throw invalid('"known" is true or false.', 'Send "known": true to mark the debate, false to unmark it.')
    return {
      body: await setDebate(ctxOf(r), r.params.slug as string, {
        a: reqStr(b, 'a', 200),
        b: reqStr(b, 'b', 200),
        known: b.known,
      }),
    }
  }),
  route('POST /v1/brains/:slug/wiki/purge', async (r) => {
    const b = obj(r.body)
    const one = int(b, 'revision', { min: 1, max: 1_000_000 })
    const many = b.revisions
    if (
      many !== undefined &&
      (!Array.isArray(many) || many.some((n) => typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1))
    ) {
      throw invalid('"revisions" is a list of revision numbers.', 'Send "revisions": [4, 5].')
    }
    const list = [...(one === undefined ? [] : [one]), ...((many as number[] | undefined) ?? [])]
    return {
      body: await purgePageRevisions(
        ctxOf(r),
        r.params.slug as string,
        compact({ address: reqStr(b, 'address', 200), pageId: str(b, 'pageId', { max: 40 }) }),
        list,
        strList(b, 'text', { maxItems: 20, maxLen: 500 }) ?? [],
        reqStr(b, 'reason'),
      ),
    }
  }),
  route('POST /v1/proposals/:id/purge', async (r) => ({
    body: await purgeProposal(ctxOf(r), r.params.id as string, reqStr(obj(r.body), 'reason')),
  })),
]

// "base": what each field was when the person read it, as {field: value}; only fields a person edits.
function baseOf(v: unknown): Partial<Record<SettingsField, unknown>> | undefined {
  if (v === undefined || v === null) return undefined
  const bad = () =>
    invalid(
      `"base" holds what each field was when you read it, such as {"staleDays": 90}: ${SETTINGS_FIELDS.join(', ')}.`,
      'Fix "base", or leave it out to save regardless.',
    )
  if (typeof v !== 'object' || Array.isArray(v)) throw bad()
  const out: Partial<Record<SettingsField, unknown>> = {}
  for (const [k, x] of Object.entries(v)) {
    if (!(SETTINGS_FIELDS as readonly string[]).includes(k)) throw bad()
    // The lifetimes are read as a whole: {type: days or null} (spec learning-memory B2).
    const lifetimes = k === 'entryLifetimes' && x !== null && typeof x === 'object' && !Array.isArray(x)
    if (x !== null && !lifetimes && !['string', 'number', 'boolean'].includes(typeof x)) throw bad()
    out[k as SettingsField] = x
  }
  return out
}
