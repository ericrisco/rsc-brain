// The wiki for agents (spec B2): read pages, the map, the decisions, the log and the guide; ask for
// the compile pack; send, read, list and withdraw proposals. Deciding is in the web only.
import { invalid } from '../../core/errors.ts'
import { limitOf } from '../../domain/listing.ts'
import { originOf, track, trackPageRead } from '../../domain/trail.ts'
import { compilePack, getGuide, PACK } from '../../domain/wiki/compile.ts'
import { GRAPH_MOST, wikiGraph } from '../../domain/wiki/graph.ts'
import { cleanupDone, HEALTH_LIMIT_MAX, wikiHealth } from '../../domain/wiki/health.ts'
import { setFine } from '../../domain/wiki/health-ok.ts'
import { HEALTH_KINDS } from '../../domain/wiki/health-todo.ts'
import {
  getPage,
  historyOf,
  listPages,
  listShort,
  pageHistory,
  pageRevision,
  wikiAreas,
  wikiDecisions,
  wikiLog,
  wikiMap,
} from '../../domain/wiki/pages.ts'
import {
  getProposal,
  listProposals,
  PROPOSAL_STATUSES,
  submitProposal,
  withdrawProposal,
} from '../../domain/wiki/proposals.ts'
import { readPages, SYNC, wikiIndex } from '../../domain/wiki/sync.ts'
import {
  followsQueue,
  QUEUE_REASONS,
  type QueueReason,
  waitingFor,
  waitingMark,
} from '../../domain/wiki/waiting.ts'
import { checkWiki, writeWiki } from '../../domain/wiki/write.ts'
import { grantWriter, listWriters, revokeWriter } from '../../domain/wiki/writers.ts'
import { MAX_REPLY_CHARS } from '../bounds.ts'
import { chunkedReply } from '../chunked-reply.ts'
import { bool, compact, flag, int, obj, oneOf, reqStr, str } from '../input.ts'
import { type Route, route } from '../router.ts'
import { whileKeyLasts } from '../state-feed.ts'
import { inTurn } from '../turns.ts'
import { ctxIn, ctxOf } from './brains.ts'

const q = (v: string | null) => (v === null || v === '' ? undefined : v)

const STATUSES = [...PROPOSAL_STATUSES, 'all'] as const

function whole(v: string | null, name: string, min: number, max: number): number | undefined {
  if (v === null || v === '') return undefined
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw invalid(`"${name}" must be a whole number from ${min} to ${max}.`, `Fix "${name}".`)
  }
  return n
}

// The list of the health to go on in.
function healthList(v: string | null) {
  if (v === null || v === '') return undefined
  const known = [...HEALTH_KINDS, 'marked' as const].find((k) => k === v)
  if (!known) throw invalid(`"kind" is one of: ${HEALTH_KINDS.join(', ')}, marked.`, 'Fix "kind".')
  return known
}

// The problems to mark: [{"address": "…", "other"?: "…"}].
function okItems(v: unknown): { address: string; other?: string | undefined }[] | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v)) throw invalid('"items" must be a list.', 'Send "items" as [{"address": "…"}].')
  return v.map((x) => {
    const o = obj(x)
    const other = str(o, 'other', { max: 200 })
    return { address: reqStr(o, 'address', 200), ...(other === undefined ? {} : { other }) }
  })
}

// "loose=1": the pages gathered at a level (no deeper part of the address); anything else is a mistake.
function looseOf(v: string | null): true | undefined {
  if (v === null) return undefined
  if (v !== '1')
    throw invalid('"loose" is "1" or left out.', 'Send loose=1 to open the pages gathered at a level.')
  return true
}
// Of a list, also "loose=all": the pages that are in no area.
const looseIn = (v: string | null): true | 'all' | undefined => {
  if (v === null || v === '1' || v === 'all') return v === 'all' ? v : looseOf(v)
  throw invalid(
    '"loose" is "1", "all" or left out.',
    'Send loose=1 for the pages gathered at a level, loose=all for those in no area.',
  )
}

export const wikiRoutes: Route[] = [
  route('GET /v1/brains/:slug/wiki/map', async (r) => {
    const status = q(r.query.get('status'))
    if (status !== undefined && status !== 'all')
      throw invalid('"status" is "all", or left out for current pages only.', 'Fix "status".')
    // By areas: a big wiki alone (1), or any wiki, its largest areas (top) or every one (all). Without «areas» every page
    // comes, as always.
    const by = r.query.get('areas')
    if (by === '1' || by === 'top' || by === 'all') {
      const areas = await inTurn(r, () =>
        wikiAreas(ctxOf(r), r.params.slug as string, {
          ...(by === '1' ? {} : { show: by }),
          tz: q(r.query.get('tz')),
        }),
      )
      // Thousands of areas do not fit in one answer either: they come in parts, as the whole map does.
      if (areas) return { body: chunkedReply('map', areas, r.query, r.viaMcp === true), compress: true }
    }
    const map = await inTurn(r, () => wikiMap(ctxOf(r), r.params.slug as string, { all: status === 'all' }))
    return { body: chunkedReply('map', map, r.query, r.viaMcp === true), compress: true }
  }),
  route('GET /v1/brains/:slug/wiki/decisions', async (r) => ({
    body: { decisions: await wikiDecisions(ctxOf(r), r.params.slug as string) },
  })),
  route('GET /v1/brains/:slug/wiki/log', async (r) => ({
    body: await wikiLog(
      ctxOf(r),
      r.params.slug as string,
      compact({
        cursor: q(r.query.get('cursor')),
        limit: limitOf(r.query.get('limit')),
        kind: q(r.query.get('kind')),
        page: q(r.query.get('page')),
      }),
    ),
  })),
  // The pages by pages, filtered and sorted (plan §3.5 G9): the list beside the graph.
  route('GET /v1/brains/:slug/wiki/pages', async (r) => {
    if (r.query.has('unreviewed'))
      throw invalid(
        '"unreviewed" is no longer a filter: what comes in with a valid key is accepted, and no page waits for a review.',
        'Leave "unreviewed" out. What waits for a person is in GET /v1/brains/{slug}/proposals.',
      )
    const body = await inTurn(r, () =>
      listPages(
        ctxOf(r),
        r.params.slug as string,
        compact({
          q: q(r.query.get('q')),
          words: r.query.get('words') === '1' || undefined,
          facets: r.query.get('facets') === '1' || undefined,
          prefix: q(r.query.get('prefix')),
          loose: looseIn(r.query.get('loose')),
          type: q(r.query.get('type')),
          status: q(r.query.get('status')),
          tag: q(r.query.get('tag')),
          linkKind: q(r.query.get('linkKind')),
          sort: q(r.query.get('sort')),
          cursor: q(r.query.get('cursor')),
          limit: limitOf(r.query.get('limit')),
        }),
      ),
    )
    return { body }
  }),
  // The same list for an agent that lists or counts (the MCP tool brain_pages): short rows.
  route('GET /v1/brains/:slug/wiki/list', async (r) => ({
    body: await inTurn(r, () =>
      listShort(
        ctxOf(r),
        r.params.slug as string,
        compact({
          q: q(r.query.get('q')),
          prefix: q(r.query.get('prefix')),
          type: q(r.query.get('type')),
          status: q(r.query.get('status')),
          tag: q(r.query.get('tag')),
          sort: q(r.query.get('sort')),
          cursor: q(r.query.get('cursor')),
          limit: limitOf(r.query.get('limit')),
        }),
      ),
    ),
  })),
  // Keeping a copy up to date: what changed, in one short answer, and many pages at once.
  route('GET /v1/brains/:slug/wiki/index', async (r) => ({
    body: await inTurn(r, () =>
      wikiIndex(
        ctxOf(r),
        r.params.slug as string,
        compact({
          stamp: q(r.query.get('stamp')),
          cursor: q(r.query.get('cursor')),
          limit: whole(r.query.get('limit'), 'limit', 1, SYNC.maxLimit),
        }),
      ),
    ),
    compress: true,
  })),
  {
    ...route('POST /v1/brains/:slug/wiki/read', async (r) => ({
      body: await readPages(ctxOf(r), r.params.slug as string, obj(r.body).addresses),
      compress: true,
    })),
    maintenance: 'reads',
  },
  // The graph, whole or one group (plan §3.5 G10).
  route('GET /v1/brains/:slug/wiki/graph', async (r) => {
    // The graph takes the list's filters only; anything else (a sort, a cursor) is a mistake worth saying.
    for (const k of r.query.keys())
      if (!['prefix', 'loose', 'most', 'q', 'type', 'status', 'tag', 'linkKind'].includes(k))
        throw invalid(
          `"${k}" is not a parameter of the graph.`,
          'Use prefix, loose, most, q, type, status, tag or linkKind.',
        )
    const loose = looseOf(r.query.get('loose'))
    return {
      body: await inTurn(r, () =>
        wikiGraph(
          ctxOf(r),
          r.params.slug as string,
          compact({
            prefix: q(r.query.get('prefix')),
            loose,
            most: whole(r.query.get('most'), 'most', 1, GRAPH_MOST),
            q: q(r.query.get('q')),
            type: q(r.query.get('type')),
            status: q(r.query.get('status')),
            tag: q(r.query.get('tag')),
            linkKind: q(r.query.get('linkKind')),
            maxChars: MAX_REPLY_CHARS,
          }),
        ),
      ),
      compress: true,
    }
  }),
  route('GET /v1/brains/:slug/wiki/health', async (r) => ({
    body: await inTurn(r, () =>
      wikiHealth(
        ctxOf(r),
        r.params.slug as string,
        compact({
          limit: whole(r.query.get('limit'), 'limit', 1, HEALTH_LIMIT_MAX),
          offset: whole(r.query.get('offset'), 'offset', 0, 1_000_000),
          kind: healthList(r.query.get('kind')),
          maxChars: MAX_REPLY_CHARS,
          small: flag(r.query.get('small')) || undefined,
        }),
      ),
    ),
  })),
  // «Fine as it is»: a curator in the web, or a key a curator let write to the wiki.
  route('POST /v1/brains/:slug/wiki/health/ok', async (r) => {
    const b = obj(r.body)
    if (typeof b.ok !== 'boolean')
      throw invalid(
        '"ok" is true or false.',
        'Send "ok": true to mark it as fine, false to take the mark off.',
      )
    return {
      body: await setFine(ctxOf(r), r.params.slug as string, {
        kind: reqStr(b, 'kind', 40),
        ok: b.ok,
        items: okItems(b.items),
        all: bool(b, 'all'),
        count: int(b, 'count', { min: 0, max: 1_000_000 }),
        reason: str(b, 'reason', { max: 4000 }),
        checkedAt: str(b, 'checkedAt', { max: 40 }),
      }),
    }
  }),
  // An agent looked and left the rest for a person.
  route('POST /v1/brains/:slug/wiki/health/done', async (r) => ({
    body: await cleanupDone(
      ctxOf(r),
      r.params.slug as string,
      str(obj(r.body), 'note', { max: 4000 }) ?? '',
      str(obj(r.body), 'checkedAt', { max: 40 }),
    ),
  })),
  route('GET /v1/brains/:slug/wiki/guide', async (r) => ({
    body: await getGuide(ctxOf(r), r.params.slug as string),
  })),
  route('GET /v1/brains/:slug/wiki/compile', async (r) => ({
    body: await inTurn(r, () =>
      compilePack(
        ctxOf(r),
        r.params.slug as string,
        compact({ maxChars: whole(r.query.get('maxChars'), 'maxChars', PACK.min, PACK.max) }),
      ),
    ),
  })),
  route('GET /v1/brains/:slug/pages/*address', async (r) => {
    const slug = r.params.slug as string
    const address = r.params.address as string
    const rev = whole(r.query.get('revision'), 'revision', 1, 1_000_000)
    // The session the read belongs to, when the client names it (spec learning-memory C1).
    const session = q(r.query.get('session'))
    // Every read of a page joins the trail («who read this page», spec B3).
    if (rev !== undefined) {
      const revision = await pageRevision(ctxOf(r), slug, address, rev)
      await trackPageRead(ctxOf(r), slug, address, session)
      return { body: { revision } }
    }
    const compare = r.query.get('compare')
    if (compare !== null) {
      const parts = compare.split(',')
      const [a, b] = parts.map((x) => whole(x, 'compare', 1, 1_000_000))
      if (parts.length !== 2 || a === undefined || b === undefined)
        throw invalid('"compare" is two revisions, e.g. 3,5.', 'Fix "compare".')
      const body = {
        a: await pageRevision(ctxOf(r), slug, address, a),
        b: await pageRevision(ctxOf(r), slug, address, b),
      }
      await trackPageRead(ctxOf(r), slug, address, session)
      return { body }
    }
    if (r.query.get('history') === '1') {
      const history = await pageHistory(ctxOf(r), slug, address)
      await trackPageRead(ctxOf(r), slug, address, session)
      return { body: { history } }
    }
    // The page and its history in one read (the web shows both on one visit: one read, not two).
    const include = q(r.query.get('include'))
    if (include !== undefined && include !== 'history')
      throw invalid('"include" is "history", or left out.', 'Fix "include".')
    const ctx = ctxOf(r)
    const reading = await getPage(ctx, slug, address)
    // The page with its history, when asked: one thousands link to does not fit in one answer and comes in parts. The
    // rest of an answer that comes in parts is the same read, not another one; a refused one is none.
    const body =
      include === 'history'
        ? chunkedReply(
            'page',
            { ...reading, history: await historyOf(ctx.db, reading.page.id) },
            r.query,
            r.viaMcp === true,
          )
        : reading
    const more =
      include === 'history' && (whole(r.query.get('offset'), 'offset', 0, Number.MAX_SAFE_INTEGER) ?? 0) > 0
    if (!more)
      await track(ctx.db, ctx, {
        brainId: reading.page.brainId,
        kind: 'read',
        resultIds: [reading.page.id],
        label: reading.page.address,
        items: [
          {
            kind: 'page',
            id: reading.page.id,
            type: reading.page.type,
            via: 'direct',
            origin: originOf('page'),
            shown: true,
          },
        ],
        ...(session ? { session } : {}),
      })
    return { body, compress: true }
  }),
  route('POST /v1/brains/:slug/proposals', async (r) => {
    const b = obj(r.body)
    const out = await submitProposal(
      ctxIn(r, b),
      r.params.slug as string,
      compact({
        title: reqStr(b, 'title'),
        reason: str(b, 'reason'),
        ops: b.ops,
        collected: b.collected,
        supersedes: str(b, 'supersedes', { max: 40 }),
        agent: str(b, 'agent'),
        maintenance: bool(b, 'maintenance'),
        requestKey: str(b, 'requestKey'),
      }),
    )
    return { status: 201, body: out }
  }),
  // A key a curator let write to the wiki sends the operations of a proposal; they apply at once (spec v0.6).
  route('POST /v1/brains/:slug/wiki/write', async (r) => {
    const b = obj(r.body)
    const out = await writeWiki(
      ctxIn(r, b),
      r.params.slug as string,
      compact({
        title: reqStr(b, 'title'),
        reason: str(b, 'reason'),
        ops: b.ops,
        collected: b.collected,
        agent: str(b, 'agent'),
        maintenance: bool(b, 'maintenance'),
        requestKey: str(b, 'requestKey'),
      }),
    )
    return { status: 201, body: out }
  }),
  // The same body as a proposal: what would block it, and what it would leave incoherent; nothing is written, so
  // it keeps answering during maintenance (what it tries is undone).
  {
    ...route('POST /v1/brains/:slug/wiki/check', async (r) => {
      const b = obj(r.body)
      return {
        body: await checkWiki(
          ctxIn(r, b),
          r.params.slug as string,
          compact({
            // A check writes nothing, so it needs no title; readPackage only wants one to be there.
            title: str(b, 'title') ?? 'Check',
            reason: str(b, 'reason'),
            ops: b.ops,
            collected: b.collected,
          }),
        ),
      }
    }),
    maintenance: 'reads',
  },
  route('GET /v1/brains/:slug/proposals', async (r) => ({
    body: await listProposals(
      ctxOf(r),
      r.params.slug as string,
      compact({
        status: oneOf({ status: q(r.query.get('status')) }, 'status', STATUSES),
        cursor: q(r.query.get('cursor')),
        limit: limitOf(r.query.get('limit')),
        mine: r.query.get('mine') === '1' || r.query.get('mine') === 'true',
        order: oneOf({ order: q(r.query.get('order')) }, 'order', ['newest', 'oldest']) as
          | 'newest'
          | 'oldest'
          | undefined,
      }),
    ),
  })),
  // The keys that write to the wiki directly (spec v0.6): its curators list them, give it in the web, take it back.
  route('GET /v1/brains/:slug/wiki/writers', async (r) => ({
    body: { writers: await listWriters(ctxOf(r), r.params.slug as string) },
  })),
  route('PUT /v1/brains/:slug/wiki/writers/:keyId', async (r) => ({
    body: { writer: await grantWriter(ctxOf(r), r.params.slug as string, r.params.keyId as string) },
  })),
  route('DELETE /v1/brains/:slug/wiki/writers/:keyId', async (r) => {
    await revokeWriter(ctxOf(r), r.params.slug as string, r.params.keyId as string)
    return { body: { removed: r.params.keyId } }
  }),
  // What waits in all the brains the caller curates (spec rsc-brain-one-queue), and the feed that says when it changes.
  // Before «:id», which would take the word for a proposal.
  route('GET /v1/proposals', async (r) => ({
    body: await waitingFor(
      ctxOf(r),
      compact({
        brain: q(r.query.get('brain')),
        reason: oneOf({ reason: q(r.query.get('reason')) }, 'reason', QUEUE_REASONS) as
          | QueueReason
          | undefined,
        cursor: q(r.query.get('cursor')),
        after: q(r.query.get('after')),
        limit: limitOf(r.query.get('limit')),
      }),
    ),
  })),
  route('GET /v1/proposals/events', async (r) => {
    await followsQueue(ctxOf(r))
    const release = r.hub.admit(r.who.credential.id)
    return {
      body: null,
      stream: (out) =>
        whileKeyLasts(r, out, release, async (who) => {
          const { total, mark } = await waitingMark({ ...ctxOf(r), who })
          return { total, mark }
        }),
    }
  }),
  route('GET /v1/proposals/:id', async (r) => ({ body: await getProposal(ctxOf(r), r.params.id as string) })),
  route('POST /v1/proposals/:id/withdraw', async (r) => ({
    body: { proposal: await withdrawProposal(ctxOf(r), r.params.id as string) },
  })),
]
