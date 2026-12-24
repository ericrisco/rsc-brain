// A wiki page (spec B6 «Wiki › Page», CA4; T017–T019). Who: any member reads; a curator edits. Job: read
// what the brain knows on a subject and check where it comes from. Done when: the person read it and
// opened its sources without leaving it. Its type and status are words, not colours; a superseded page
// leads to its replacement; each source opens in a panel beside the page (the address only gains
// ?source=, the page stays in place, Esc returns the keyboard to the source). Links from and to it come
// grouped by kind; a link to a page still to write says so. «Who read this» is for curators only (pack
// rule 7). The body is markdown rendered with raw HTML off (lib/markdown.ts): the one place the web
// writes HTML it did not build itself.

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import type { ApiError } from '../../api/client.ts'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { invalidate } from '../../api/resource.ts'
import { clip, LONG_TITLE, short } from '../../lib/clip.ts'
import { splitFront } from '../../lib/front.ts'
import { renderMarkdown } from '../../lib/markdown.ts'
import { groupLinks, groupReaders, withoutRedundantMentions } from '../../lib/wiki.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { SectionHead } from '../../ui/Section.tsx'
import { viewState } from '../../ui/state.ts'
import { ErrorState, FormAlert, Skeleton } from '../../ui/states.tsx'
import type { BrainOne } from '../Brain.tsx'
import { EvidenceSection } from '../Evidence.tsx'
import { correctHref, entryHref } from '../journal/common.tsx'
import { changeHref, reviewHref } from '../review/data.ts'
import {
  blockedNow,
  isCurator,
  mapHref,
  pageHref,
  ReviewTag,
  Said,
  StatusTag,
  TypeTag,
  useBrain,
} from './common.tsx'
import { entryResource, type LinkView, pageResource, type Reading, readersResource } from './data.ts'
import { PageEdit, UnsavedEdit, wikiNotice } from './Edit.tsx'
import { History, RecentHistory } from './History.tsx'

function NoPage({ slug, address }: { slug: string; address: string }) {
  return (
    <>
      <h1 class="title">{T.wiki.noPageTitle(address)}</h1>
      <p class="lead">{T.wiki.noPageLead}</p>
      <p class="actions">
        <a class="button" href={mapHref(slug)}>
          {T.wiki.backToMap}
        </a>
      </p>
    </>
  )
}

function Notice({ slug, reading }: { slug: string; reading: Reading }) {
  const w = T.wiki
  const { page } = reading
  if (page.status === 'superseded') {
    const by =
      /superseded by "([^"]+)"/.exec(reading.notice ?? '')?.[1] ??
      reading.links.in.find((l) => l.kind === 'supersedes')?.address
    return (
      <p class="alert warn" role="note">
        <span class="kind">{w.statuses.superseded}</span>
        {by ? (
          <span>
            {w.supersededBy} <a href={pageHref(slug, by)}>{by}</a>.
          </span>
        ) : (
          <span>{w.superseded}</span>
        )}
      </p>
    )
  }
  const long = w.statusLong[page.status]
  if (!long) return null
  return (
    <p class="alert warn" role="note">
      <span class="kind">{w.statuses[page.status]}</span>
      <span>{long}</span>
    </p>
  )
}

function LinkItem({ slug, l, label }: { slug: string; l: LinkView; label?: string }) {
  const state = T.wiki.linkState[l.state]
  return (
    <li class={l.state === 'ok' ? undefined : `link-${l.state}`}>
      <a href={pageHref(slug, l.address)} {...clip(label ?? l.title ?? l.address)}>
        {label ?? l.title ?? l.address}
      </a>
      {l.title && !label ? <span class="meta mono"> {l.address}</span> : null}
      {state ? <span class="tag warn">{state}</span> : null}
    </li>
  )
}

// A law has hundreds of articles that link to it: the first few, and the rest when asked.
const LINKS_SHOWN = 8
function FoldedLinks({ slug, items }: { slug: string; items: LinkView[] }) {
  const [all, setAll] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // Folded again, the button is far up the page: whoever pressed it goes with it.
  const folded = useRef(false)
  useLayoutEffect(() => {
    if (folded.current) button.current?.scrollIntoView({ block: 'nearest' })
    folded.current = false
  }, [all])
  const shown = all ? items : items.slice(0, LINKS_SHOWN)
  return (
    <>
      <ul class="plain">
        {shown.map((l) => (
          <LinkItem key={`${l.kind}:${l.address}`} slug={slug} l={l} />
        ))}
      </ul>
      {items.length > LINKS_SHOWN ? (
        <button
          type="button"
          class="button quiet"
          aria-expanded={all ? 'true' : 'false'}
          ref={button}
          onClick={() => {
            folded.current = all
            setAll(!all)
          }}
        >
          {all ? T.wiki.showFewer : T.wiki.showAll(items.length)}
        </button>
      ) : null}
    </>
  )
}

function LinkGroups({
  slug,
  title,
  links,
  none,
  names,
}: {
  slug: string
  title: string
  links: LinkView[]
  none: string
  names: Record<string, string>
}) {
  const id = `links-${title.replace(/\W+/g, '-').toLowerCase()}`
  return (
    // A group inside the Links region, named by its heading; not a form, so not a fieldset.
    // biome-ignore lint/a11y/useSemanticElements: see above
    <div role="group" aria-labelledby={id} class="link-groups">
      <h3 id={id} class="aside-sub">
        {title}
      </h3>
      {links.length === 0 ? (
        <p class="muted small">{none}</p>
      ) : (
        groupLinks(withoutRedundantMentions(links)).map((g) => (
          <div key={g.kind} class="link-kind">
            <h4>{names[g.kind] ?? g.kind}</h4>
            <FoldedLinks slug={slug} items={g.items} />
          </div>
        ))
      )}
    </div>
  )
}

function Sources({ slug, reading, curator }: { slug: string; reading: Reading; curator: boolean }) {
  const w = T.wiki
  const { path, url, route } = useLocation()
  const open = (id: string) => {
    const q = new URLSearchParams(url.split('?')[1] ?? '')
    q.set('source', id)
    // Opening a source adds a step to the history, which closing it takes back (Back then leaves the page,
    // as the person expects; it never just reopens the panel).
    opened = true
    route(`${path}?${q.toString()}`)
  }
  return (
    <section class="aside-block card pad" aria-labelledby="sources-title">
      <SectionHead id="sources-title" title={w.sources} meta={reading.sources.length} />
      {reading.sources.length === 0 ? (
        <p class="muted small">{w.noSources}</p>
      ) : (
        <ul class="plain sources">
          {reading.sources.map((s) =>
            'entryId' in s ? (
              <li key={s.entryId}>
                {s.state === 'active' ? (
                  <button
                    type="button"
                    class="linkish"
                    data-source={s.entryId}
                    onClick={() => open(s.entryId)}
                  >
                    {s.title ?? s.entryId}
                  </button>
                ) : (
                  <span>
                    {s.state === 'forgotten' && curator ? (
                      <a href={entryHref(slug, s.entryId)} class="mono">
                        {s.entryId}
                      </a>
                    ) : (
                      <span class="mono">{s.entryId}</span>
                    )}{' '}
                    <span class="tag warn">
                      {s.state === 'forgotten' ? w.sourceForgotten : w.sourcePurged}
                    </span>
                  </span>
                )}
              </li>
            ) : (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.title ?? s.url}
                </a>
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  )
}

// Whether the open source panel was opened from this page (a step in the history to take back on close),
// or came with the address (a link or a reload: closing replaces the address instead).
let opened = false

// The entry a source points at, beside the page (a modal side panel: the page stays where it was).
export function SourcePanel({ slug, id, onClose }: { slug: string; id: string; onClose: () => void }) {
  // Gone by any way (Back too): the step it added is taken back already.
  useEffect(
    () => () => {
      opened = false
    },
    [],
  )
  const r = entryResource(id)
  const e = r.data.value?.entry
  const w = T.wiki
  return (
    <Dialog
      open
      title={e?.title ?? w.sourceTitle}
      onClose={onClose}
      class="sheet side"
      closeLabel={w.closePanel}
    >
      {e ? (
        <article class="source-entry">
          <p class="meta">
            {w.entryFrom(e.type, T.date(e.createdAt))} · <span class="mono">{e.id}</span>
          </p>
          <p class="entry-text">{e.content}</p>
          <p>
            <a href={entryHref(slug, e.id)}>{w.openInJournal}</a>
          </p>
          {e.tags.length ? (
            <p class="meta">
              {e.tags.map((t) => (
                <span key={t} class="tag">
                  {t}
                </span>
              ))}
            </p>
          ) : null}
        </article>
      ) : r.error.value ? (
        <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
      ) : (
        <Skeleton rows={2} label={w.sourceLoading} />
      )}
    </Dialog>
  )
}

function Readers({ slug, address }: { slug: string; address: string }) {
  const r = readersResource(slug, address)
  const w = T.wiki
  const d = r.data.value
  return (
    <section class="aside-block card pad" aria-labelledby="readers-title">
      <SectionHead id="readers-title" title={w.readers} />
      <p class="muted small">{w.readersLead}</p>
      {d ? (
        d.items.length === 0 && !d.older ? (
          <p class="muted small">{w.noReaders}</p>
        ) : (
          <ul class="plain readers">
            {groupReaders(d.items).map((x) => (
              <li key={x.key}>
                <span>{x.name}</span>
                {x.via ? <span class="meta"> {w.viaClient(x.via)}</span> : null}
                <span class="meta">
                  {' '}
                  · {w.readTimes(x.count)} · {w.lastRead(T.dateTime(x.last))}
                </span>
              </li>
            ))}
            {d.older ? <li class="meta">{w.older(d.older.reads + d.older.contexts)}</li> : null}
          </ul>
        )
      ) : r.error.value ? (
        <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
      ) : (
        <Skeleton rows={1} />
      )}
    </section>
  )
}

function Tabs({
  slug,
  address,
  view,
  curator,
}: {
  slug: string
  address: string
  view: string
  curator: boolean
}) {
  const base = pageHref(slug, address)
  const w = T.wiki
  const items = [
    { v: 'read', href: base, label: w.read },
    { v: 'history', href: `${base}?view=history`, label: w.history },
    ...(curator ? [{ v: 'edit', href: `${base}?view=edit`, label: w.edit }] : []),
  ]
  return (
    <nav class="tabs" aria-label={w.view}>
      {items.map((i) => (
        <a key={i.v} href={i.href} data-view={i.v} aria-current={view === i.v ? 'page' : undefined}>
          {i.label}
        </a>
      ))}
    </nav>
  )
}

// A curator, in the web, protects the page or takes the protection off (spec learning-memory A3): a switch, its line
// in the log, and the agents' changes to it then wait for a person.
function Protection({ slug, reading }: { slug: string; reading: Reading }) {
  const w = T.wiki
  const on = reading.page.protected === true
  const [pending, setPending] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const flip = async () => {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      await api.call('protectPage', {
        path: { slug, address: reading.page.address },
        body: { protected: !on },
      })
      invalidate(`brain:${slug}:wiki`)
      setSaid(on ? w.unprotectedNow : w.protectedNow)
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setPending(false)
    }
  }
  return (
    <section class="aside-block card pad" aria-labelledby="protect-title">
      <SectionHead id="protect-title" title={w.protection} />
      <FormAlert error={error} />
      <div class="switch-row">
        <Button
          kind="secondary"
          role="switch"
          aria-checked={on ? 'true' : 'false'}
          aria-describedby="protect-hint"
          pending={pending}
          blocked={blockedNow(false)}
          onClick={() => void flip()}
        >
          <span class="switch-mark" aria-hidden="true">
            {on ? '●' : '○'}
          </span>{' '}
          {w.protectLabel}
          <span class="switch-state">{on ? w.protectOn : w.protectOff}</span>
        </Button>
      </div>
      <p class="hint" id="protect-hint">
        {w.protectHint}
      </p>
      <Said text={said} />
    </section>
  )
}

function Head({ slug, reading, view }: { slug: string; reading: Reading; view: string }) {
  const { page } = reading
  const area = page.address.split('/')[0] ?? ''
  // Each view names itself (the tab of the browser says it too).
  const title =
    view === 'edit'
      ? T.wiki.editTitle(short(page.title, LONG_TITLE))
      : view === 'history'
        ? T.wiki.historyTitle(short(page.title, LONG_TITLE))
        : page.title
  return (
    <>
      <nav class="crumbs" aria-label={T.wiki.crumbs}>
        <a href={mapHref(slug)}>{T.wiki.map}</a>
        <span aria-hidden="true"> / </span>
        <span class="mono">{area}</span>
      </nav>
      {/* Whole, whatever its length: a long one in smaller letters. */}
      <h1 class={page.title.length > LONG_TITLE ? 'title long' : 'title'}>{title}</h1>
      <p class="page-meta meta">
        <TypeTag type={page.type} /> <StatusTag status={page.status} />{' '}
        {page.unreviewed ? (
          <>
            <ReviewTag page={page} agent={reading.agentReview?.agent} />{' '}
          </>
        ) : null}
        {page.protected ? (
          <>
            <span class="tag" data-mark="protected">
              {T.wiki.protectedTag}
            </span>{' '}
          </>
        ) : null}
        <span class="mono">{page.address}</span> <span>{T.wiki.revision(page.revision)}</span>{' '}
        <span>{T.wiki.updated(T.date(page.updatedAt))}</span>
      </p>
    </>
  )
}

// «Something wrong here?»: the corrections in force about this page (agents get them first when their work
// is about it), and adding one for contributors and curators.
// Whether «Something wrong here?» shows: to those who may add a correction, or when one is in force.
const mayCorrect = (brain: BrainOne) =>
  ['contributor', 'curator'].includes(brain.role) && brain.status !== 'archived'
const wrongShown = (brain: BrainOne, reading: Reading) =>
  mayCorrect(brain) || (reading.corrections ?? []).length > 0

function Wrong({ slug, brain, reading }: { slug: string; brain: BrainOne; reading: Reading }) {
  const w = T.wiki
  const open = reading.corrections ?? []
  const may = mayCorrect(brain)
  if (!wrongShown(brain, reading)) return null
  return (
    <section class="aside-block card pad" aria-labelledby="wrong-title">
      <SectionHead id="wrong-title" title={w.wrongTitle} meta={open.length || undefined} />
      {open.length ? (
        <ul class="plain relations" aria-label={w.openCorrections}>
          {open.map((c) => (
            <li key={c.id}>
              <a href={entryHref(slug, c.id)}>{c.title}</a>
              <span class="meta">
                {' '}
                · {c.appliesTo ? w.correctionFor(c.appliesTo) : w.correctionForAll} · {c.author.name},{' '}
                {T.date(c.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {may ? (
        <>
          <p class="muted small">{w.wrongLead}</p>
          <p>
            <a class="button secondary" href={correctHref(slug, { page: reading.page.address })}>
              {w.addCorrection}
            </a>
          </p>
        </>
      ) : null}
    </section>
  )
}

// Which agent reviewed the page, whose key it used, when and why; for a curator, the change it kept, to keep it too or
// undo it (spec rsc-brain-agent-review).
function AgentReviewed({ review, slug }: { review: NonNullable<Reading['agentReview']>; slug: string }) {
  const w = T.wiki
  return (
    <section class="aside-block card pad" aria-labelledby="agent-review-title" data-agent-review="">
      <SectionHead id="agent-review-title" title={w.byAgent} />
      <p class="agent-review">
        {w.byAgentOn(review.agent, T.dateTime(review.at))} {w.byAgentKey(review.keyName, review.owner.name)}{' '}
        {w.byAgentNoPerson}
      </p>
      {review.reason ? <p class="agent-review">{w.byAgentWhy(review.reason)}</p> : null}
      {review.change ? (
        <p class="agent-review">
          <a href={changeHref(slug, review.change)}>{w.byAgentChange}</a>
        </p>
      ) : null}
    </section>
  )
}

function ReadView({ slug, brain, reading }: { slug: string; brain: BrainOne; reading: Reading }) {
  const { page } = reading
  const { path, query, route } = useLocation()
  const w = T.wiki
  // Metadata a tool wrote at the start is no part of what a person reads; it is a click away, and stays in the text.
  const { front, body } = splitFront(page.body)
  const html = renderMarkdown(body, { slug, links: reading.links.out })
  const source = query.source
  return (
    <div class="wiki-page">
      <article class="page-main card pad" aria-labelledby="page-panel-title">
        <SectionHead
          id="page-panel-title"
          title={w.types[page.type] ?? page.type}
          about={<span class="mono">{page.address}</span>}
          meta={w.statuses[page.status] ?? page.status}
        />
        <Notice slug={slug} reading={reading} />
        {page.summary ? <p class="lead">{page.summary}</p> : null}
        {/* The one HTML the web did not build itself: markdown rendered with raw HTML off and links checked
            (lib/markdown.ts, plan risk 5). */}
        <div class="prose" dangerouslySetInnerHTML={{ __html: html }} />
        {front ? (
          <details class="front">
            <summary>{w.frontTitle}</summary>
            <pre class="code">{front}</pre>
          </details>
        ) : null}
        {page.tags.length ? (
          <p class="meta tags">
            {page.tags.map((t) => (
              <span key={t} class="tag">
                {t}
              </span>
            ))}
          </p>
        ) : null}
        <EvidenceSection slug={slug} id={page.id} />
      </article>
      <aside class="page-aside" aria-label={w.aside}>
        <Sources slug={slug} reading={reading} curator={brain.role === 'curator'} />
        <section class="aside-block card pad" aria-labelledby="links-title">
          <SectionHead
            id="links-title"
            title={w.links}
            meta={
              withoutRedundantMentions(reading.links.out).length +
              withoutRedundantMentions(reading.links.in).length
            }
          />
          <LinkGroups
            slug={slug}
            title={w.linksOut}
            links={reading.links.out}
            none={w.noLinksOut}
            names={w.kinds}
          />
          <LinkGroups
            slug={slug}
            title={w.linksIn}
            links={reading.links.in}
            none={w.noLinksIn}
            names={w.kindsIn}
          />
        </section>
        {page.reviewedByAgent && reading.agentReview ? (
          <AgentReviewed review={reading.agentReview} slug={slug} />
        ) : page.unreviewed && isCurator(brain) ? (
          <p class="note">
            {T.wiki.unreviewedTitle}{' '}
            <a href={reading.reviewChange ? changeHref(slug, reading.reviewChange) : reviewHref(slug)}>
              {T.wiki.openReview}
            </a>
          </p>
        ) : null}
        {isCurator(brain) ? <Protection slug={slug} reading={reading} /> : null}
        <Wrong slug={slug} brain={brain} reading={reading} />
        <RecentHistory slug={slug} address={page.address} />
        {isCurator(brain) ? <Readers slug={slug} address={page.address} /> : null}
      </aside>
      {source ? (
        <SourcePanel
          key={source}
          slug={slug}
          id={source}
          onClose={() => {
            if (opened) {
              opened = false
              history.back()
            } else {
              const q = new URLSearchParams(query)
              q.delete('source')
              const qs = q.toString()
              route(qs ? `${path}?${qs}` : path, true)
            }
            // The keyboard goes back to the source that opened the panel.
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>(`[data-source="${CSS.escape(source)}"]`)?.focus(),
            )
          }}
        />
      ) : null}
    </div>
  )
}

// The screen a page's address is shown on: the same one when an old address led to its new one, so what
// the person was doing there (typing in its editor) is not taken down by the move.
export const sameScreen = new Map<string, string>()
export const screenKey = (slug: string, address: string) =>
  sameScreen.get(`${slug}/${address}`) ?? `${slug}/${address}`

export function WikiPage({ slug, address }: { slug: string; address: string }) {
  const { brain, gate } = useBrain(slug)
  const r = pageResource(slug, address)
  useFresh(r)
  const { path, query, route } = useLocation()
  const reading = r.data.value
  // An old address leads here: the address bar shows where the page lives now.
  const moved = reading && reading.page.address !== address ? reading.page.address : null
  useEffect(() => {
    if (moved && reading) {
      const qs = new URLSearchParams(query).toString()
      const at = pageHref(slug, moved)
      // The page is known already: under its new address it shows at once, and an editor being typed in
      // stays as it is (it is not taken down while the page loads again).
      const there = pageResource(slug, moved)
      if (!there.data.value) there.data.value = reading
      sameScreen.set(`${slug}/${moved}`, sameScreen.get(`${slug}/${address}`) ?? `${slug}/${address}`)
      // The old address keeps working; the page says it moved.
      if (wikiNotice.value?.path !== at) wikiNotice.value = { path: at, text: T.wiki.movedFrom(address) }
      route(`${at}${qs ? `?${qs}` : ''}`, true)
    }
  }, [moved])
  if (!brain) return gate
  const state = viewState({
    loading: r.loading.value,
    data: reading,
    error: r.error.value,
    online: online.value,
  })
  if (state === 'loading') return <Skeleton rows={5} />
  if (!reading) {
    const e = r.error.value
    if (e?.code === 'page_not_found') return <NoPage slug={slug} address={address} />
    return e ? <ErrorState error={e} onRetry={() => void r.reload()} /> : null
  }
  const curator = isCurator(brain)
  const view = query.view === 'history' || query.view === 'edit' ? query.view : 'read'
  return (
    <>
      <Head slug={slug} reading={reading} view={view} />
      <Tabs slug={slug} address={reading.page.address} view={view} curator={curator} />
      <Said text={wikiNotice.value?.path === path ? wikiNotice.value.text : null} />
      {curator && view !== 'edit' ? <UnsavedEdit slug={slug} reading={reading} /> : null}
      {view === 'history' ? (
        <History slug={slug} brain={brain} reading={reading} />
      ) : view === 'edit' ? (
        <PageEdit slug={slug} brain={brain} reading={reading} />
      ) : (
        <ReadView slug={slug} brain={brain} reading={reading} />
      )}
    </>
  )
}
