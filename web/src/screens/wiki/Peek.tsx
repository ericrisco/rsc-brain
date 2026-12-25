// A page looked at beside the list it is in (spec rsc-brain-wiki-library, D3): what the row says of it at once, and its
// text and its links when they come. It is the same safe reading as the page itself: markdown with raw HTML off.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { ago } from '../../lib/brains.ts'
import { clip } from '../../lib/clip.ts'
import { splitFront } from '../../lib/front.ts'
import { inSight } from '../../lib/invisible.ts'
import { startOf } from '../../lib/library.ts'
import { renderMarkdown } from '../../lib/markdown.ts'
import { withoutRedundantMentions } from '../../lib/wiki.ts'
import { heard } from '../../live/library.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { pageHref, StatusTag } from './common.tsx'
import { changedAt, type LinkView, type PageRow, type Reading } from './data.ts'
import { typeName } from './Front.tsx'
import { Notice } from './Page.tsx'

// Held down, an arrow goes by many pages: only where it rests is read (each read is also a line of «Who read this»).
const REST = 120
const LINKS = 6

type Seen = { address: string; reading?: Reading; error?: ApiError }

// The page at the address looked at, and nothing of another: an answer that comes late is dropped. `at`: when its row says it
// changed last; one that is not among the rows is asked for when something changes in the wiki. It is read again only when
// it changed after it was read, since each reading is a line of «Who read this».
function useReading(slug: string, address: string, at: string | undefined, wait: { current: boolean }) {
  const [seen, setSeen] = useState<Seen>({ address })
  const [again, setAgain] = useState('')
  // The last one asked for: only another one waits for the arrows to rest.
  const asked = useRef('')
  const mine: Seen = seen.address === address ? seen : { address }
  const read = mine.reading?.page
  const news = at && read && at > read.updatedAt ? at : ''
  useEffect(() => {
    let live = true
    const ask = () =>
      api.call<Reading>('page', { path: { slug, address } }).then(
        (reading) => live && setSeen({ address, reading }),
        (error: ApiError) =>
          live &&
          setSeen((s) =>
            s.address === address && s.reading && error.status !== 404 ? s : { address, error },
          ),
      )
    const t = setTimeout(
      () => {
        asked.current = address
        void ask()
      },
      wait.current && asked.current !== address ? REST : 0,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [slug, address, news, again])
  // Something changed in the wiki, and no row says whether it was this page.
  const tick = heard.value
  const last = useRef(tick)
  const now = read?.address ?? address
  // Nor once its row went, as it does when the page is moved.
  const alone = at === undefined
  const was = useRef(alone)
  useEffect(() => {
    if (last.current === tick && was.current === alone) return
    last.current = tick
    was.current = alone
    if (at !== undefined || !read) return
    let live = true
    changedAt(slug, now).then(
      (t) => {
        if (live && (t === null || t > read.updatedAt)) setAgain((x) => `${x}.`)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [tick, alone])
  return { ...mine, again: () => setAgain((x) => `${x}.`) }
}

function Links({ slug, title, links }: { slug: string; title: string; links: LinkView[] }) {
  if (!links.length) return null
  return (
    <div class="lib-links">
      <h3>
        {title} <span class="muted">{formatNumber(links.length)}</span>
      </h3>
      <ul>
        {links.slice(0, LINKS).map((x) => {
          const name = inSight(x.title ?? x.address)
          return (
            <li key={`${x.kind}:${x.address}`}>
              <a href={pageHref(slug, x.address)} {...clip(name)}>
                {name}
              </a>
              {T.wiki.linkState[x.state] ? <span class="tag warn">{T.wiki.linkState[x.state]}</span> : null}
            </li>
          )
        })}
      </ul>
      {links.length > LINKS ? <p class="meta">{T.home.andMore(links.length - LINKS)}</p> : null}
    </div>
  )
}

export function Peek({
  slug,
  address,
  row,
  wait,
  onClose,
}: {
  slug: string
  address: string
  row: PageRow | undefined
  // Whether an arrow brought it here, so the next one may be close.
  wait: { current: boolean }
  onClose: () => void
}) {
  const l = T.library
  const w = T.wiki
  const { reading, error, again } = useReading(slug, address, row?.updatedAt, wait)
  const box = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  // Another page starts at its top. Where only one part of the screen shows, the keyboard comes here with it.
  useLayoutEffect(() => {
    if (!box.current) return
    box.current.scrollTop = 0
    const list = box.current.parentElement?.querySelector<HTMLElement>('.lib-list')
    if (list && list.offsetParent === null) {
      document.getElementById('main')?.scrollTo(0, 0)
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    }
  }, [address])
  const page = reading?.page
  const known = page ?? row
  const href = pageHref(slug, page?.address ?? address)
  const text = page ? startOf(splitFront(page.body).body) : null
  const title = inSight(known?.title ?? address)
  return (
    <aside ref={box} class="lib-peek" aria-label={l.look}>
      <header class="lib-peek-bar">
        <button type="button" class="button quiet lib-to-list" onClick={onClose}>
          <Icon name="right" size={16} />
          {l.toList}
        </button>
        <a class="button primary" href={href}>
          {l.openPage}
        </a>
        <button
          type="button"
          class="button quiet lib-close"
          aria-label={w.closePanel}
          title={w.closePanel}
          onClick={onClose}
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      {error?.status === 404 ? (
        <div class="state" data-state="gone" role="status">
          <h2 ref={heading} tabIndex={-1}>
            {l.gone}
          </h2>
          <p>{l.goneHow}</p>
          <p class="meta mono">{inSight(address)}</p>
        </div>
      ) : (
        <article>
          {known ? (
            <p class="lib-peek-meta">
              <span class="tag lib-type">
                <i class={`dot t-${known.type}`} aria-hidden="true" />
                {typeName(known.type)}
              </span>{' '}
              <StatusTag status={known.status} />
            </p>
          ) : null}
          <h2 ref={heading} tabIndex={-1} class="lib-peek-title">
            {title}
          </h2>
          {known?.summary ? <p class="lead">{inSight(known.summary)}</p> : null}
          {known ? (
            <p class="meta lib-peek-facts">
              <span class="mono">{page?.address ?? address}</span>
              <span>{l.changed(ago(known.updatedAt) ?? T.date(known.updatedAt))}</span>
              {reading?.lastChange?.authorName ? (
                <span>{w.by(inSight(reading.lastChange.authorName))}</span>
              ) : null}
            </p>
          ) : null}
          {error ? (
            <ErrorState
              error={error}
              onRetry={() => {
                // The button goes with what it says: the keyboard stays in the panel.
                heading.current?.focus({ preventScroll: true })
                again()
              }}
              focus={false}
            />
          ) : !reading || !text ? (
            <Skeleton rows={4} />
          ) : (
            <>
              <Notice slug={slug} reading={reading} />
              {text.text.trim() ? (
                <div
                  class="prose"
                  // The same as the page: markdown rendered with raw HTML off and links checked (lib/markdown.ts).
                  dangerouslySetInnerHTML={{
                    __html: renderMarkdown(text.text, { slug, links: reading.links.out }),
                  }}
                />
              ) : (
                <p class="muted">{l.noText}</p>
              )}
              {text.more ? (
                <p>
                  <a href={href}>{l.goesOn}</a>
                </p>
              ) : null}
              <Links slug={slug} title={w.linksOut} links={withoutRedundantMentions(reading.links.out)} />
              <Links slug={slug} title={w.linksIn} links={withoutRedundantMentions(reading.links.in)} />
            </>
          )}
        </article>
      )}
    </aside>
  )
}
