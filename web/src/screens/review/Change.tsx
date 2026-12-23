// A change of «Review later», opened (spec learning-memory A2; spec web-decidir-brain-factory, B1a). Who: a curator, in
// the web. Job: see what an agent did and keep it or undo it. Done when: it is decided, and the next one is a click away.
// A long change does not come as one long page: an index says every part with how much it changed and whether it was
// looked at, the first parts are open and the rest wait folded, and the decision stays at the foot of the screen. j and k
// go from part to part and v marks one as seen; no key keeps or undoes.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import {
  changeTitle,
  lineCounts,
  matches,
  opCounts,
  openAtFirst,
  saveSeen,
  seenIn,
  seenKey,
} from '../../lib/parts.ts'
import { me } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Icon } from '../../ui/icons.tsx'
import { ErrorState, FormAlert, Skeleton } from '../../ui/states.tsx'
import { entryHref } from '../journal/common.tsx'
import { blockedNow, isCurator, pageHref, useBrain, WikiHead } from '../wiki/common.tsx'
import {
  type Change,
  changeHref,
  changeResource,
  changesResource,
  type Part,
  reviewed,
  reviewHref,
  type UndoAnswer,
} from './data.ts'
import { PartCard, partTitle, Size } from './PartCard.tsx'
import { AgentReview, StateTag, UndoDialog, When, whoLine } from './ReviewLater.tsx'

const w = T.review
const store = () => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
const linesOf = (p: Part) => {
  const c = lineCounts(p.diff)
  return c.added + c.removed
}
// From this many parts on, the index can be narrowed by words.
const FIND_FROM = 12

// Which parts are open and which were looked at. What was looked at is kept in this browser.
function useParts(id: string, parts: Part[] | undefined) {
  const account = me().data.value?.account.id ?? ''
  const key = parts ? seenKey(account, id, parts) : null
  const [seen, setSeen] = useState<ReadonlySet<number>>(new Set())
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set())
  useEffect(() => {
    if (!parts || !key) return
    const before = seenIn(store(), key)
    setSeen(before)
    // What was looked at before stays folded: the review goes on where it was left.
    const rest = parts.filter((p) => !before.has(p.part))
    setOpen(openAtFirst((rest.length ? rest : parts).map((p) => ({ part: p.part, lines: linesOf(p) }))))
  }, [key])
  const toggle = (part: number, on: boolean) =>
    setOpen((o) => {
      const n = new Set(o)
      if (on) n.add(part)
      else n.delete(part)
      return n
    })
  const mark = (part: number, on: boolean) => {
    const n = new Set(seen)
    if (on) n.add(part)
    else n.delete(part)
    setSeen(n)
    if (key) saveSeen(store(), key, n)
    // Seen, it folds and leaves the next one near.
    toggle(part, !on)
  }
  const all = (on: boolean) => setOpen(new Set(on ? (parts ?? []).map((p) => p.part) : []))
  return { seen, open, toggle, mark, all }
}

const toggleOf = (part: number) => document.querySelector<HTMLElement>(`[data-part-toggle="${part}"]`)
function goTo(part: number) {
  const el = toggleOf(part)
  if (!el) return
  el.focus({ preventScroll: true })
  el.closest('article')?.scrollIntoView({ block: 'start' })
}

// j and k go through the parts, v marks the one in focus. Never while typing, and never what decides.
function usePartKeys(parts: Part[], seen: ReadonlySet<number>, mark: (part: number, on: boolean) => void) {
  const now = useRef({ parts, seen, mark })
  now.current = { parts, seen, mark }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !['j', 'k', 'v'].includes(e.key)) return
      const t = e.target as HTMLElement | null
      if (t && (t.matches('textarea, select, input:not([type=checkbox])') || t.isContentEditable)) return
      if (document.querySelector('dialog[open]')) return
      const { parts: ps, seen: s, mark: m } = now.current
      if (ps.length < 2) return
      const card = document.activeElement?.closest<HTMLElement>('[data-part]')
      const at = card ? ps.findIndex((p) => p.part === Number(card.dataset.part)) : -1
      if (e.key === 'v') {
        const p = ps[at]
        if (!p) return
        const on = !s.has(p.part)
        m(p.part, on)
        const next = ps[at + 1]
        if (on && next) requestAnimationFrame(() => goTo(next.part))
      } else {
        const next = ps[e.key === 'j' ? Math.min(at + 1, ps.length - 1) : Math.max(at - 1, 0)]
        if (next) goTo(next.part)
      }
      e.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
}

function Index({
  parts,
  seen,
  onPick,
}: {
  parts: Part[]
  seen: ReadonlySet<number>
  onPick: (part: number) => void
}) {
  const [words, setWords] = useState('')
  const shown = parts.filter((p) => matches(words, { address: p.address, title: partTitle(p) }))
  return (
    <nav class="part-index" aria-label={w.indexLabel}>
      {parts.length >= FIND_FROM ? (
        <input
          type="search"
          class="input part-find"
          aria-label={w.findPart}
          placeholder={w.findPart}
          value={words}
          onInput={(e) => setWords((e.currentTarget as HTMLInputElement).value)}
        />
      ) : null}
      {shown.length ? (
        <ol>
          {shown.map((p) => (
            <li key={p.part}>
              <a
                href={`#part-${p.part}`}
                class={seen.has(p.part) ? 'seen' : undefined}
                onClick={(e) => {
                  e.preventDefault()
                  onPick(p.part)
                }}
              >
                <span class="index-mark">
                  {seen.has(p.part) ? (
                    <>
                      <Icon name="check" size={14} />
                      <span class="sr-only">{w.seen}: </span>
                    </>
                  ) : (
                    <span class="index-dot" aria-hidden="true" />
                  )}
                </span>
                <span class="index-name">{partTitle(p)}</span>
                <Size p={p} />
              </a>
            </li>
          ))}
        </ol>
      ) : (
        <p class="muted small">{w.noPart}</p>
      )}
    </nav>
  )
}

export function ChangeScreen({ slug, id }: { slug: string; id: string }) {
  const { brain, gate } = useBrain(slug)
  const r = changeResource(slug, id)
  useFresh(r)
  // The changes still awaiting review, for «Next change» (usability T1, M3).
  const awaiting = changesResource(slug, 'pending_review')
  useFresh(awaiting)
  const [keeping, setKeeping] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [replaced, setReplaced] = useState<
    NonNullable<Extract<UndoAnswer, { undone: unknown }>['overwritten']>
  >([])
  const [error, setError] = useState<ApiError | null>(null)
  const [undoing, setUndoing] = useState(false)
  const status = useRef<HTMLParagraphElement>(null)
  const d = r.data.value
  const view = useParts(id, d?.parts)
  usePartKeys(d?.parts ?? [], view.seen, view.mark)
  const totals = useMemo(() => {
    let added = 0
    let removed = 0
    for (const p of d?.parts ?? []) {
      const c = lineCounts(p.diff)
      added += c.added
      removed += c.removed
    }
    return { added, removed }
  }, [d])
  // After Keep or Undo, the keyboard goes to what happened (usability T1, M3).
  useEffect(() => {
    if (said) status.current?.focus()
  }, [said])
  if (!brain) return gate
  const back = (
    <p class="back-link">
      <a href={reviewHref(slug)}>{w.back}</a>
    </p>
  )
  if (!d) {
    return (
      <>
        {back}
        {r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : (
          <Skeleton rows={4} />
        )}
      </>
    )
  }
  const { change, parts } = d
  const nextId = awaiting.data.value?.items.find((c) => c.id !== id)?.id ?? null
  const curator = isCurator(brain)
  // What an agent kept is still a person's to keep or undo.
  const byAgent = change.state === 'kept_by_agent'
  const open = change.state === 'pending_review' || change.state === 'partly_undone' || byAgent
  const several = parts.length > 1
  const pages = change.pages ?? parts.map((p) => ({ address: p.address, op: p.op }))
  const keep = async () => {
    if (keeping) return
    setKeeping(true)
    setError(null)
    try {
      const a = await api.call<{ change: Change }>('keepChange', { path: { id } })
      r.data.value = { ...d, change: a.change }
      reviewed(slug)
      setSaid(w.kept)
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setKeeping(false)
    }
  }
  const pick = (part: number) => {
    view.toggle(part, true)
    requestAnimationFrame(() => goTo(part))
  }
  return (
    <div class="change-screen">
      {back}
      <WikiHead title={changeTitle(change)}>
        <StateTag state={change.state} />
      </WikiHead>
      <p class="change-what">
        <strong>
          {opCounts(pages)
            .map((x) => w.opsCount(x.op, x.n))
            .join(' · ')}
        </strong>
        {totals.added || totals.removed ? <span>{w.linesChanged(totals.added, totals.removed)}</span> : null}
        <span class="meta">
          {whoLine(change)} · <When at={change.at} />
        </span>
      </p>
      {change.agentReview ? (
        <p class="agent-review" data-agent-review="">
          <AgentReview review={change.agentReview} />
        </p>
      ) : null}
      {change.comment ? (
        <p class="note undone-why">
          {w.undoneWhy(change.comment)}
          {change.correction ? (
            <>
              {' '}
              <a href={entryHref(slug, change.correction)}>{w.viewCorrection}</a>
            </>
          ) : null}
        </p>
      ) : null}
      <div class={several ? 'change-parts' : 'change-parts alone'}>
        {several ? (
          <aside class="change-side">
            <details class="index-fold" open>
              <summary>
                <span>{w.parts(parts.length)}</span>
                <span class="meta">{w.seenOf(view.seen.size, parts.length)}</span>
              </summary>
              <Index parts={parts} seen={view.seen} onPick={pick} />
            </details>
          </aside>
        ) : null}
        <section aria-labelledby="parts-title" class="change-list">
          <div class="change-list-head">
            <h2 id="parts-title" class="sec-title">
              {several ? w.partsTitle : w.partTitle}
            </h2>
            {several ? (
              <Button kind="quiet" onClick={() => view.all(view.open.size < parts.length)}>
                {view.open.size < parts.length ? w.openAll : w.foldAll}
              </Button>
            ) : null}
          </div>
          {parts.map((p) => (
            <PartCard
              key={p.part}
              slug={slug}
              p={p}
              entries={d.sourceEntries}
              several={several}
              open={view.open.has(p.part)}
              seen={view.seen.has(p.part)}
              onToggle={(on) => view.toggle(p.part, on)}
              onSeen={(on) => view.mark(p.part, on)}
            />
          ))}
          {several ? <p class="keys-hint">{w.partKeys}</p> : null}
        </section>
      </div>
      {(curator && open) || said || error ? (
        <section class="decide-bar" aria-label={w.decideLabel}>
          <FormAlert error={error} />
          <p class="said ok" role="status" tabIndex={-1} ref={status}>
            {said}
            {replaced.map((x) => (
              <span key={x.address} class="replaced">
                {' '}
                {x.revisions.length ? <>{w.replaced(x.revisions, x.address, x.editedBy)} </> : null}
                {x.leftAsIs?.includes('links_in') ? <>{w.leftAsIs(x.address)} </> : null}
                <a href={`${pageHref(slug, x.address)}?view=history`}>{w.pageHistory}</a>
              </span>
            ))}
          </p>
          <div class="decide-bar-row">
            {curator && open ? (
              <>
                <Button
                  kind="primary"
                  pending={keeping}
                  pendingLabel={w.keeping}
                  blocked={blockedNow(false)}
                  onClick={() => void keep()}
                >
                  {w.keep}
                </Button>
                <Button onClick={() => setUndoing(true)} blocked={blockedNow(false)}>
                  {w.undo}
                </Button>
                <p class="hint">{byAgent ? w.keepHintAgent : w.keepHint}</p>
              </>
            ) : null}
            {said ? (
              nextId ? (
                <a class="button primary" href={changeHref(slug, nextId)}>
                  {w.next}
                </a>
              ) : (
                <a class="button" href={reviewHref(slug)}>
                  {w.toList}
                </a>
              )
            ) : null}
          </div>
        </section>
      ) : null}
      {curator ? (
        <UndoDialog
          key={String(undoing)}
          open={undoing}
          onClose={() => setUndoing(false)}
          slug={slug}
          change={change}
          parts={parts}
          onDone={(a) => {
            setUndoing(false)
            if ('alreadyUndone' in a) setSaid(w.alreadyUndone)
            else {
              setReplaced(a.overwritten ?? [])
              setSaid(
                [w.undone(a.undone.length), a.discarded.length ? w.discarded(a.discarded.length) : '']
                  .filter(Boolean)
                  .join(' '),
              )
              void r.reload()
            }
          }}
        />
      ) : null}
    </div>
  )
}
