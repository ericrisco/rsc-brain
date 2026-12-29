// The permission of a person, in the card of what was done with it (spec rsc-brain-cleanup-with-permission, L8): who gave it, how
// rsc-brain knows, with which words, and what came of each thing it covered. For the curators, as the rest of the card. It never
// says that a person pressed yes: a program can answer by itself.
import { inSight } from '../../lib/invisible.ts'
import {
  doneWith,
  type Permit,
  type PermitPage,
  type PermitProposal,
  type SleepTold,
  saidOf,
  seenSaid,
  undoneOf,
} from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { entryHref } from '../journal/common.tsx'
import { proposalHref } from '../proposals/data.ts'
import { pageHref } from '../wiki/common.tsx'

const c = T.cleanup
// More pages than these that it left protected are folded.
const NAMED = 3

export function Permits({ slug, sleep }: { slug: string; sleep: SleepTold }) {
  const permits = sleep.permits ?? []
  if (permits.length === 0) return null
  const undone = new Set(sleep.changedPages.filter((p) => p.undone).map((p) => p.address))
  const approved = permits.some((p) => p.proposals.some((x) => x.outcome === 'approved'))
  return (
    <>
      <ul class="permits" aria-label={c.permits}>
        {permits.map((p, i) => (
          <li key={p.id} class="permit">
            {permits.length > 1 ? (
              <p>
                <strong>{c.permitOf(i + 1, permits.length)}</strong>
              </p>
            ) : null}
            <One slug={slug} p={p} open={sleep.state === 'open'} undone={undone} />
          </li>
        ))}
      </ul>
      {approved && undoneOf(sleep).how === 'all' ? <p>{c.approvedGone}</p> : null}
    </>
  )
}

function One({ slug, p, open, undone }: { slug: string; p: Permit; open: boolean; undone: Set<string> }) {
  const who = inSight(p.by.name)
  const words = saidOf(p.words)
  const done = doneWith(p)
  const covers = [
    p.proposals.length ? c.proposals(p.proposals.length) : null,
    p.pages.length ? c.pagesOf(p.pages.length) : null,
  ].filter(Boolean)
  const proposal = (x: PermitProposal) => <Proposal slug={slug} x={x} />
  const page = (x: PermitPage) => (
    <>
      <Page slug={slug} x={x} />
      {undone.has(x.address) ? (
        <>
          {' '}
          <span class="tag">{T.sleep.pageUndone}</span>
        </>
      ) : null}
    </>
  )
  return (
    <>
      <p>{(p.how === 'asked' ? c.asked : c.told)(who, T.dateTime(p.at))}</p>
      {words ? (
        <>
          <p>{c.words}</p>
          <blockquote class="permit-words">
            <bdi>{words}</bdi>
          </blockquote>
        </>
      ) : (
        <p class="muted">{c.wordsGone}</p>
      )}
      {p.seenIn ? <Seen slug={slug} seen={p.seenIn} who={who} /> : null}
      {covers.length ? (
        <p>
          {p.scope === 'all' ? c.coversAll : c.coversSome} {covers.join(', ')}.
        </p>
      ) : null}
      {done.nothing ? <p>{open ? c.nothingYet : c.nothing}</p> : null}
      <Some title={c.approved} of={done.approved} each={proposal} />
      <Some title={c.returned} of={done.returned} each={proposal} />
      <Some title={c.again} of={done.again} each={proposal} />
      <Some title={c.changed} of={done.changed} each={page} />
      <Some
        title={open ? c.untouchedYet : c.untouched}
        of={done.untouched}
        each={(x) => ('id' in x ? proposal(x) : page(x))}
      />
    </>
  )
}

// How many of something, which opens to name them: a permission covers a hundred things.
function Some<X>({
  title,
  of,
  each,
}: {
  title: (n: number) => string
  of: X[]
  each: (x: X) => preact.ComponentChildren
}) {
  if (of.length === 0) return null
  return (
    <details class="sleep-pages">
      <summary>{title(of.length)}</summary>
      <ul class="plain">
        {of.map((x, i) => (
          <li key={i}>{each(x)}</li>
        ))}
      </ul>
    </details>
  )
}

function Proposal({ slug, x }: { slug: string; x: PermitProposal }) {
  if (!x.title) return <span class="muted">{c.goneProposal}</span>
  return (
    <a href={proposalHref(slug, x.id)}>
      <bdi>{inSight(x.title)}</bdi>
    </a>
  )
}
function Page({ slug, x }: { slug: string; x: PermitPage }) {
  return (
    <a href={pageHref(slug, x.address)}>
      <bdi>{named(x)}</bdi>
    </a>
  )
}

// A page whose title was purged goes by its address.
const named = (x: { title: string | null; address: string }) => (x.title ? inSight(x.title) : x.address)

// The agent had read a text with those same words. It proves nothing: a person may say what a note says.
function Seen({ slug, seen, who }: { slug: string; seen: NonNullable<Permit['seenIn']>; who: string }) {
  const href = !seen.title
    ? null
    : seen.kind === 'entry'
      ? entryHref(slug, seen.id)
      : seen.address
        ? pageHref(slug, seen.address)
        : null
  return (
    <div class="alert warn" role="note">
      <span class="kind">{T.kind.warning}</span>
      <span>
        {seenSaid(seen, who)}{' '}
        {href ? <a href={href}>{seen.kind === 'entry' ? c.openEntry : c.openPage}</a> : null}
      </span>
    </div>
  )
}

// A page that took the place of a protected one and is protected since: nobody protected that one, so it says who protected the
// other.
export function Protected({ slug, sleep }: { slug: string; sleep: SleepTold }) {
  const pages = sleep.protectedPages ?? []
  if (pages.length === 0) return null
  const list = (
    <ul class="plain protected-pages">
      {pages.map((p) => (
        <li key={p.address}>
          {p.by ? c.protectedBy(named(p), inSight(p.by.name)) : c.protectedBySomebody(named(p))}{' '}
          <a href={pageHref(slug, p.address)} aria-label={c.openNamed(named(p))}>
            {c.openPage}
          </a>
        </li>
      ))}
    </ul>
  )
  if (pages.length <= NAMED) return list
  return (
    <details class="sleep-pages">
      <summary>{c.protectedMany(pages.length)}</summary>
      {list}
    </details>
  )
}
