// «Review later» (spec learning-memory A2; plan §4.3). Who: the curators of the brain, in the web. Job: look at what
// agents changed in the wiki and either keep it or undo it, whole or in parts. Done when: nothing waits, or the
// person kept or undid the change they opened. List first, oldest at the top, as the inbox of proposals; j and k
// move through the list and Enter opens a change (Change.tsx). Several can be kept at once, the chosen ones or all that
// waited, after saying what that means (spec web-decidir-brain-factory, B1b). Undoing asks first, in a dialog: all or some parts (a part
// another part needs comes along), an optional comment that teaches the agent, and — when a page changed since —
// the choice to undo over it, page by page. An address another page took is never taken back.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import type { ApiError } from '../../api/client.ts'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { ago } from '../../lib/brains.ts'
import { chosenIn, chosenKey, saveChosen } from '../../lib/chosen.ts'
import { clip } from '../../lib/clip.ts'
import { inSight } from '../../lib/invisible.ts'
import { changeTitle, NAMED, opCounts } from '../../lib/parts.ts'
import { useLive } from '../../live/follow.ts'
import { me } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { Empty, ErrorState, FormAlert, Skeleton } from '../../ui/states.tsx'
import { More, usePages } from '../journal/Lists.tsx'
import { blockedNow, isCurator, ReviewNav, useBrain, WikiHead } from '../wiki/common.tsx'
import {
  type Change,
  type ChangePage,
  type Conflict,
  changeHref,
  changesResource,
  type KeptMany,
  PAGE_SIZE,
  type Part,
  reviewed,
  reviewHref,
  SINCE,
  type Since,
  STATES,
  type State,
  sinceOf,
  type UndoAnswer,
  withNeeders,
} from './data.ts'
import { partTitle } from './PartCard.tsx'

const w = T.review

// Who made it, with which key, from which run: «by Cole with Cole writer · run r_12». How many pages it touched is
// said apart, by what happened to them.
export const whoLine = (c: Change) =>
  [w.by(c.actor.name, c.keyName), c.ref ? w.run(c.ref.replace(/^run\s+/i, '')) : null]
    .filter(Boolean)
    .join(' · ')

// When, relative, with the exact time for a hover and for machines (usability T1, M1).
export function When({ at }: { at: string }) {
  return (
    <time dateTime={at} title={T.dateTime(at)}>
      {w.applied(ago(at) ?? T.date(at))}
    </time>
  )
}

// Which agent kept it, when, with whose key and why (spec rsc-brain-agent-review).
export function AgentReview({
  review,
  brief,
}: {
  review: NonNullable<Change['agentReview']>
  brief?: boolean
}) {
  return (
    <>
      {w.byAgentOn(review.agent, T.dateTime(review.at))}
      {brief ? '.' : <> {w.byAgentKey(review.keyName, review.account.name)}</>}
      {review.reason ? <> {w.byAgentWhy(inSight(review.reason))}</> : null}
    </>
  )
}

export function StateTag({ state }: { state: Change['state'] }) {
  const tone = state === 'pending_review' ? ' warn' : state === 'kept' ? ' ok' : ''
  return <span class={`tag${tone}`}>{w.states[state] ?? state}</span>
}

// j and k move through the links of a list, Enter follows the one in focus (the browser does that).
function useListKeys(ref: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'j' && e.key !== 'k')) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const links = [...el.querySelectorAll<HTMLAnchorElement>('a[data-row]')]
      if (!links.length) return
      const at = links.indexOf(document.activeElement as HTMLAnchorElement)
      const next = e.key === 'j' ? Math.min(at + 1, links.length - 1) : Math.max(at - 1, 0)
      links[at === -1 ? 0 : next]?.focus()
      e.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [ref.current])
}

// «Review later» is the curators' tray: anyone else is told why, and what happens to their own changes,
// instead of an error from the server (e2e Alex, round 2).
export function ReviewList({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  if (!brain) return gate
  if (brain.role !== 'curator')
    return (
      <>
        <WikiHead title={w.title} lead={w.lead} />
        <ReviewNav brain={brain} at="changes" />
        <Empty title={w.curatorsOnlyTitle}>
          <p>{w.curatorsOnlyLead}</p>
        </Empty>
      </>
    )
  return <CuratorList slug={slug} />
}

// What a row says a change did: with few pages, each one and what happened to it; with many, how many of each and the
// first ones (spec web-decidir-brain-factory, B1b).
function Touched({ c }: { c: Change }) {
  const pages = c.pages ?? []
  if (!pages.length) return null
  if (pages.length <= NAMED)
    return <p class="meta touched">{pages.map((x) => w.touched(x.op, x.address)).join(' · ')}</p>
  return (
    <p class="touched">
      <strong>
        {opCounts(pages)
          .map((x) => w.opsCount(x.op, x.n))
          .join(' · ')}
      </strong>{' '}
      <span class="meta">
        {pages
          .slice(0, NAMED)
          .map((x) => x.address)
          .join(', ')}{' '}
        {w.andMore(pages.length - NAMED)}
      </span>
    </p>
  )
}

// How many the server keeps in one go.
const AT_ONCE = 500

// Keeping several at once: what it does is said before, and it takes one more click. What it keeps is settled when it
// opens (`ask`), and what arrives while the person reads the question stays waiting, as the question says. `ids`: the
// chosen ones; without them, everything that waited when the list was read.
type Ask = { ids: string[] | null; total: number; until: string | undefined; since: string | undefined }
function KeepManyDialog({
  slug,
  ask,
  onClose,
  onDone,
}: {
  slug: string
  ask: Ask
  onClose: () => void
  onDone: (kept: number) => void
}) {
  const [pending, setPending] = useState(false)
  const [done, setDone] = useState(0)
  const [error, setError] = useState<ApiError | null>(null)
  const { ids, total, until, since } = ask
  const n = ids ? ids.length : total
  const send = async () => {
    if (pending) return
    setPending(true)
    setError(null)
    let kept = 0
    try {
      if (ids) {
        for (let i = 0; i < ids.length; i += AT_ONCE) {
          const some = ids.slice(i, i + AT_ONCE)
          const a = await api.call<KeptMany>('keepChanges', { path: { slug }, body: { ids: some } })
          kept += a.kept
          setDone(kept)
        }
      } else {
        // The server keeps up to 500 in one go; the rest follow, and what is done stays done.
        for (;;) {
          const a = await api.call<KeptMany>('keepChanges', {
            path: { slug },
            body: { until, ...(since ? { since } : {}) },
          })
          kept += a.kept
          setDone(kept)
          if (a.left === 0 || a.kept === 0) break
        }
      }
      reviewed(slug)
      onDone(kept)
    } catch (e) {
      if (kept) reviewed(slug)
      setError(e as ApiError)
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog open title={w.keepManyTitle(n)} onClose={onClose} locked={pending}>
      <p>{ids ? w.keepManyLead : w.keepAllLead}</p>
      <p class="muted">{w.keepManyAfter}</p>
      <FormAlert error={error} />
      <div class="actions">
        <Button
          kind="primary"
          pending={pending}
          pendingLabel={done ? w.keptSoFar(done, n) : w.keeping}
          blocked={blockedNow(false)}
          onClick={() => void send()}
        >
          {w.keepMany(n)}
        </Button>
        <Button kind="quiet" onClick={onClose}>
          {w.cancel}
        </Button>
      </div>
    </Dialog>
  )
}

function CuratorList({ slug }: { slug: string }) {
  const { query, route } = useLocation()
  const { brain } = useBrain(slug)
  const state = (STATES as readonly string[]).includes(query.state ?? '')
    ? (query.state as State)
    : 'pending_review'
  const since = (SINCE as readonly string[]).includes(query.since ?? '') ? (query.since as Since) : 'all'
  const r = changesResource(slug, state, since)
  useFresh(r)
  useLive(slug)
  const d = r.data.value
  const first = useMemo(() => d, [d])
  const p = usePages<Change>(
    first,
    (next) => {
      const from = sinceOf(since)
      return api.call<ChangePage>('changes', {
        path: { slug },
        query: { state, limit: PAGE_SIZE, cursor: next, ...(from ? { since: from } : {}) },
      })
    },
    (x) => x.id,
  )
  const list = useRef<HTMLUListElement>(null)
  useListKeys(list)
  const account = me().data.value?.account.id ?? ''
  const key = chosenKey(account, slug, state, since)
  // Another tab or another time is another list, with its own choice.
  const [picked, setPicked] = useState({ key, ids: chosenIn(key) })
  if (picked.key !== key) setPicked({ key, ids: chosenIn(key) })
  const chosen = picked.key === key ? picked.ids : chosenIn(key)
  const setChosen = (ids: ReadonlySet<string>) => {
    saveChosen(key, ids)
    setPicked({ key, ids })
  }
  const [asking, setAsking] = useState<Ask | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (said) status.current?.focus()
  }, [said])
  const label = w.states[state] ?? state
  // What waits for a person can be kept from here; an archived brain only reads.
  const act = isCurator(brain) && (state === 'pending_review' || state === 'kept_by_agent')
  // What was chosen stays chosen when the live list reads its first page again and the ones shown further down go.
  const here = [...chosen]
  const away = here.filter((id) => !p.items.some((c) => c.id === id)).length
  const allHere = p.items.length > 0 && p.items.every((c) => chosen.has(c.id))
  const total = p.first?.total ?? 0
  const ask = (ids: string[] | null) => setAsking({ ids, total, until: d?.asOf, since: sinceOf(since) })
  return (
    <>
      <WikiHead title={w.title} lead={w.lead} />
      <ReviewNav brain={brain} at="changes" />
      <div class="list-tools">
        <nav class="chips" aria-label={w.nav}>
          {STATES.map((s) => (
            <a key={s} href={reviewHref(slug, s)} aria-current={s === state ? 'page' : undefined}>
              {w.states[s]}
            </a>
          ))}
        </nav>
        <form class="since" onSubmit={(e) => e.preventDefault()}>
          <label for="review-since">{w.since}</label>
          <select
            id="review-since"
            value={since}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLSelectElement).value
              const q = new URLSearchParams()
              if (state !== 'pending_review') q.set('state', state)
              if (v !== 'all') q.set('since', v)
              const qs = q.toString()
              route(qs ? `${reviewHref(slug)}?${qs}` : reviewHref(slug), true)
            }}
          >
            {SINCE.map((x) => (
              <option key={x} value={x}>
                {w.sinceOptions[x]}
              </option>
            ))}
          </select>
        </form>
      </div>
      <p class="said ok" role="status" tabIndex={-1} ref={status}>
        {said}
      </p>
      {!p.first ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : (
          <Skeleton rows={4} />
        )
      ) : p.items.length === 0 ? (
        state === 'pending_review' ? (
          <Empty title={w.noneTitle}>
            <p>{w.noneLead}</p>
          </Empty>
        ) : (
          <Empty title={w.noneIn(label)}>
            <p>
              <a href={reviewHref(slug)}>{w.states.pending_review}</a>
            </p>
          </Empty>
        )
      ) : (
        <section class="tray card" aria-labelledby="review-title">
          <div class="tray-head">
            {act ? (
              <label class="tray-all">
                <input
                  type="checkbox"
                  checked={allHere}
                  ref={(el) => {
                    if (el) el.indeterminate = here.length > 0 && !allHere
                  }}
                  onChange={() =>
                    setChosen(allHere ? new Set() : new Set([...chosen, ...p.items.map((c) => c.id)]))
                  }
                />
                <span class="sr-only">{w.chooseAll(p.items.length)}</span>
              </label>
            ) : null}
            <h2 id="review-title" class="sec-title">
              {here.length ? w.chosen(here.length) : w.count(total)}
              {away ? <span class="meta"> · {w.chosenAway(away)}</span> : null}
            </h2>
            {act ? (
              <div class="tray-acts">
                {here.length ? (
                  <>
                    <Button
                      kind="quiet"
                      onClick={() => {
                        setChosen(new Set())
                        document.querySelector<HTMLElement>('.tray-all input')?.focus()
                      }}
                    >
                      {w.clearChosen}
                    </Button>
                    <Button kind="primary" onClick={() => ask(here)} blocked={blockedNow(false)}>
                      {w.keepMany(here.length)}
                    </Button>
                  </>
                ) : state === 'pending_review' && total > 1 ? (
                  <Button onClick={() => ask(null)} blocked={blockedNow(false)}>
                    {w.keepAll(total)}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <ul
            class="tray-list"
            aria-label={w.list}
            aria-describedby="review-keys"
            ref={list}
            data-review-list=""
          >
            {p.items.map((c) => {
              const title = changeTitle(c)
              return (
                <li key={c.id} class={chosen.has(c.id) ? 'chosen' : undefined}>
                  {act ? (
                    <label class="tray-pick">
                      <input
                        type="checkbox"
                        checked={chosen.has(c.id)}
                        onChange={(e) => {
                          const on = (e.currentTarget as HTMLInputElement).checked
                          const n = new Set(chosen)
                          if (on) n.add(c.id)
                          else n.delete(c.id)
                          setChosen(n)
                        }}
                      />
                      <span class="sr-only">{w.choose(title)}</span>
                    </label>
                  ) : null}
                  <div class="tray-row">
                    <p class="list-title">
                      <a href={changeHref(slug, c.id)} data-row="" {...clip(title)}>
                        {title}
                      </a>{' '}
                      {state === 'all' || c.state === 'partly_undone' ? <StateTag state={c.state} /> : null}
                    </p>
                    <Touched c={c} />
                    <p class="meta">
                      {whoLine(c)} · <When at={c.at} />
                    </p>
                    {c.state === 'kept_by_agent' && c.agentReview ? (
                      <p>
                        <AgentReview review={c.agentReview} brief />
                      </p>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
          <div class="tray-foot">
            <More p={p} />
            <p class="keys-hint" id="review-keys">
              {w.keys}
            </p>
          </div>
        </section>
      )}
      {asking ? (
        <KeepManyDialog
          slug={slug}
          ask={asking}
          onClose={() => setAsking(null)}
          onDone={(n) => {
            setAsking(null)
            setChosen(new Set())
            setSaid(w.keptMany(n))
          }}
        />
      ) : null}
    </>
  )
}

export function UndoDialog({
  open,
  onClose,
  slug,
  change,
  parts,
  onDone,
}: {
  open: boolean
  onClose: () => void
  slug: string
  change: Change
  parts: Part[]
  onDone: (a: UndoAnswer) => void
}) {
  const applied = parts.filter((p) => p.state === 'applied')
  const [some, setSome] = useState(false)
  const [chosen, setChosen] = useState<number[]>([])
  const [comment, setComment] = useState('')
  const [overwrite, setOverwrite] = useState<string[]>([])
  const [conflict, setConflict] = useState<Conflict | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState(false)
  const going = some ? withNeeders(parts, chosen) : applied.map((p) => p.part)
  const send = async () => {
    if (pending || going.length === 0) return
    setPending(true)
    setError(null)
    try {
      const a = await api.call<UndoAnswer>('undoChange', {
        path: { id: change.id },
        body: {
          ...(some ? { parts: going } : {}),
          ...(comment.trim() ? { comment: comment.trim() } : {}),
          ...(overwrite.length ? { overwrite } : {}),
        },
      })
      reviewed(slug)
      onDone(a)
    } catch (e) {
      const x = e as ApiError
      if (x.code === 'undo_conflict') {
        const f = x.fields as Partial<Conflict>
        setConflict({ pages: f.pages ?? [], ...(f.addresses ? { addresses: f.addresses } : {}) })
      }
      setError(x)
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog open={open} title={w.undoTitle} onClose={onClose} locked={pending}>
      <form
        class="undo-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <p>{w.undoLead}</p>
        <fieldset class="choice">
          <legend class="sr-only">{w.undoTitle}</legend>
          <div class="pick">
            <input
              type="radio"
              id="undo-all"
              name="undo-scope"
              checked={!some}
              onChange={() => setSome(false)}
            />
            <label for="undo-all">{w.undoAll}</label>
          </div>
          {applied.length > 1 ? (
            <div class="pick">
              <input
                type="radio"
                id="undo-some"
                name="undo-scope"
                checked={some}
                onChange={() => setSome(true)}
              />
              <label for="undo-some">{w.undoSome}</label>
            </div>
          ) : null}
        </fieldset>
        {some ? (
          <ul class="plain undo-parts" aria-label={w.undoSome}>
            {applied.map((p) => {
              const forced = going.includes(p.part) && !chosen.includes(p.part)
              const hint = forced ? `undo-part-${p.part}-hint` : undefined
              return (
                <li key={p.part}>
                  <div class="pick">
                    <input
                      type="checkbox"
                      id={`undo-part-${p.part}`}
                      checked={going.includes(p.part)}
                      disabled={forced}
                      aria-describedby={hint}
                      onChange={(e) => {
                        const on = e.currentTarget.checked
                        setChosen((c) => (on ? [...c, p.part] : c.filter((x) => x !== p.part)))
                      }}
                    />
                    <label for={`undo-part-${p.part}`}>
                      {partTitle(p)}{' '}
                      {partTitle(p) === p.address ? null : <span class="meta">{p.address}</span>}
                    </label>
                  </div>
                  {forced ? (
                    <p class="hint" id={hint}>
                      {w.undoNeeds(
                        parts
                          .filter((x) => p.dependsOn.includes(x.part) && going.includes(x.part))
                          .map(partTitle),
                      )}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        ) : null}
        {conflict && (conflict.pages.length || conflict.addresses?.length) ? (
          <div class="alert warn" role="alert" data-state="undo-conflict">
            <p>
              <strong>{w.conflictTitle}</strong>
            </p>
            {conflict.pages.length ? (
              <>
                <p>{applied.length > 1 ? w.conflictLead : w.conflictLeadOne}</p>
                <ul class="plain">
                  {conflict.pages.map((c) => (
                    <li key={c.address}>
                      <div class="pick">
                        <input
                          type="checkbox"
                          id={`overwrite-${c.address}`}
                          checked={overwrite.includes(c.address)}
                          onChange={(e) => {
                            const on = e.currentTarget.checked
                            setOverwrite((o) => (on ? [...o, c.address] : o.filter((x) => x !== c.address)))
                          }}
                        />
                        <label for={`overwrite-${c.address}`}>{w.overwrite(c.address)}</label>
                      </div>
                      {c.differs && !c.differs.includes('revision') ? (
                        <p class="hint">
                          {[
                            ...(c.links ?? []).map((l) => w.linkChanged(l.from, l.kind, l.now)),
                            ...c.differs
                              .filter((d) => d.startsWith('linked_page:'))
                              .map((d) => w.linkedPageChanged(d.slice(12))),
                            ...c.differs
                              .filter((d) => ['status', 'addresses', 'links_out'].includes(d))
                              .map((d) => w.otherChanged(d.replace('_', ' '))),
                          ].join(' ')}{' '}
                          {w.overwriteKeeps}
                        </p>
                      ) : c.editedAt ? (
                        <p class="hint">
                          {w.editedAfter(c.editedBy ?? '', c.address, T.dateTime(c.editedAt))}{' '}
                          {w.overwriteNote}
                        </p>
                      ) : (
                        <p class="hint mono">
                          {w.conflictPage(c.address, c.changeRevision, c.currentRevision)}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {conflict.addresses?.length ? (
              <>
                <ul class="plain">
                  {conflict.addresses.map((a) => (
                    <li key={a.address}>{w.addressTaken(a.address, a.heldBy)}</li>
                  ))}
                </ul>
                <p>{w.addressHow}</p>
              </>
            ) : null}
          </div>
        ) : (
          <FormAlert error={error} />
        )}
        <label class="field-label" for="undo-comment">
          {w.comment}
        </label>
        <textarea
          id="undo-comment"
          class="input"
          rows={3}
          maxLength={2000}
          aria-describedby="undo-comment-hint"
          value={comment}
          onInput={(e) => setComment(e.currentTarget.value)}
        />
        <p class="hint" id="undo-comment-hint">
          {w.commentHint}
        </p>
        <div class="actions">
          <Button
            type="submit"
            kind="danger"
            pending={pending}
            pendingLabel={w.undoing}
            blocked={blockedNow(false)}
          >
            {w.confirmUndo}
          </Button>
          <Button kind="quiet" onClick={onClose}>
            {w.cancel}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
