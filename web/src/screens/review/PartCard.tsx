// One part of a change, folded or open (spec web-decidir-brain-factory, B1): its head says which page, what happened to
// it, how much it changed and whether the person has looked at it; open, a new page reads as the page it will be (and, on
// request, as it was written: a mark of the text that does not show when read is seen there), and a changed one as what
// went and what came.
import { useState } from 'preact/hooks'
import { splitFront } from '../../lib/front.ts'
import { inSight } from '../../lib/invisible.ts'
import { renderMarkdown } from '../../lib/markdown.ts'
import { lineCounts } from '../../lib/parts.ts'
import { wordDiff } from '../../lib/wiki.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'
import { pageHref } from '../wiki/common.tsx'
import { BodyDiff, BodyLines, ListDiff, Words } from '../wiki/History.tsx'
import type { Field, Part, SourceEntry, SourceRef } from './data.ts'
import { Unseen } from './Unseen.tsx'

const w = T.review

// The server's unified diff of a body (its hunks), as the text before and after around each change, so the part shows
// the same word-by-word difference a proposal does.
export function sidesOf(diff: string): { a: string; b: string } {
  const a: string[] = []
  const b: string[] = []
  for (const l of diff.split('\n')) {
    // Between two pieces of the text there are lines nobody touched: said, so what was apart does not read together.
    if (l.startsWith('@@') && (a.length || b.length)) {
      a.push('⋯')
      b.push('⋯')
    }
    if (l.startsWith('@@') || l.startsWith('\\')) continue
    if (l.startsWith('+')) b.push(l.slice(1))
    else if (l.startsWith('-')) a.push(l.slice(1))
    else {
      const same = l.startsWith(' ') ? l.slice(1) : l
      a.push(same)
      b.push(same)
    }
  }
  return { a: a.join('\n'), b: b.join('\n') }
}

// The title a part goes by: the one the change left, or its address.
export function partTitle(p: Part): string {
  if (p.title) return inSight(p.title)
  const f = p.fields.find((x) => x.field === 'title')
  return f && !f.purged && typeof f.after === 'string' && f.after ? inSight(f.after) : p.address
}

// How much of the page changed, as two figures; a part that only links or moves has none.
export function Size({ p }: { p: Part }) {
  if (!p.diff || p.diff === 'purged') return null
  const { added, removed } = lineCounts(p.diff)
  if (!added && !removed) return null
  return (
    <span class="part-size">
      <span class="sr-only">{w.linesChanged(added, removed)}</span>
      <span class="plus" aria-hidden="true">
        +{formatNumber(added)}
      </span>
      {removed ? (
        <span class="minus" aria-hidden="true">
          −{formatNumber(removed)}
        </span>
      ) : null}
    </span>
  )
}

// What a link, move, merge or status operation did, in words (usability T1, M2).
function whatOf(p: Part): string | null {
  const o = p.operation
  if (!o) return null
  if (o.op === 'link' && o.to) return w.linkedTo(o.to, o.kind ?? 'related')
  if (o.op === 'unlink' && o.to) return w.unlinkedFrom(o.to, o.kind ?? 'related')
  if (o.op === 'move' && o.from && o.to) return w.movedFrom(o.from, o.to)
  if (o.op === 'merge' && o.from) return w.mergedFrom(o.from, p.address)
  if (o.op === 'status' && o.status) return w.statusSet(T.wiki.statuses[o.status] ?? o.status)
  return null
}

// A source as a person knows it: the title of the entry, or that it is one they may not read any more. Two with the same
// title are told apart by their id.
function sourceNames(entries: SourceEntry[]): (s: SourceRef) => string {
  const byId = new Map(entries.map((e) => [e.id, e]))
  return (s) => {
    if (!('entryId' in s)) return s.title ? `${s.title} (${s.url})` : s.url
    const e = byId.get(s.entryId)
    const twin = entries.some((x) => x.id !== s.entryId && x.title !== null && x.title === e?.title)
    const name = !e?.title
      ? `${T.proposals.sourceEntry} ${s.entryId}`
      : twin
        ? `${e.title} (${e.id})`
        : e.title
    return e && e.state !== 'active' ? w.sourceIs(name, w.sourceStates[e.state] ?? e.state) : name
  }
}

const wordOf = (f: Field['field'], v: string) =>
  f === 'type' ? (T.wiki.types[v] ?? v) : f === 'status' ? (T.wiki.statuses[v] ?? v) : v
const linkText = (l: { kind: string; to: string }) => `${T.wiki.kinds[l.kind] ?? l.kind} ${l.to}`

// What the part changed besides the body, as a proposal and the history of a page show it: words for a text, what came
// and went for a list.
function Fields({ fields, entries }: { fields: Field[]; entries: SourceEntry[] }) {
  const source = sourceNames(entries)
  const show = (f: Field) => {
    if (f.field === 'sources')
      return <ListDiff a={(f.before ?? []).map(source)} b={(f.after ?? []).map(source)} />
    if (f.field === 'links')
      return <ListDiff a={(f.before ?? []).map(linkText)} b={(f.after ?? []).map(linkText)} />
    if (f.field === 'tags')
      return <Words segments={wordDiff((f.before ?? []).join(', '), (f.after ?? []).join(', '))} />
    return <Words segments={wordDiff(wordOf(f.field, f.before ?? ''), wordOf(f.field, f.after ?? ''))} />
  }
  return (
    <>
      {fields.map((f) => (
        <div key={f.field} class="diff-part" data-field={f.field}>
          <h4>{T.wiki.parts[f.field]}</h4>
          {show(f)}
        </div>
      ))}
    </>
  )
}

// What a new page holds besides its text: said once, not as a difference against nothing.
function Holds({ fields, entries }: { fields: Field[]; entries: SourceEntry[] }) {
  const source = sourceNames(entries)
  const list = (items: string[]) =>
    items.length === 1 ? (
      items[0]
    ) : (
      <ul class="plain">
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    )
  const value = (f: Field) =>
    f.field === 'sources'
      ? list((f.after ?? []).map(source).map((x) => inSight(x)))
      : f.field === 'links'
        ? list((f.after ?? []).map(linkText))
        : f.field === 'tags'
          ? inSight((f.after ?? []).join(', '))
          : inSight(wordOf(f.field, f.after ?? ''))
  // The title is the head of the card.
  const rest = fields.filter((f) => f.field !== 'title')
  if (!rest.length) return null
  return (
    <dl class="holds">
      {rest.map((f) => (
        <div key={f.field} data-field={f.field}>
          <dt>{T.wiki.parts[f.field]}</dt>
          <dd>{value(f)}</dd>
        </div>
      ))}
    </dl>
  )
}

// The text of a new page, as it reads or as it was written.
function NewText({ slug, text }: { slug: string; text: string }) {
  const [raw, setRaw] = useState(false)
  const { body } = splitFront(text)
  return (
    <div class="new-text" data-field="body">
      <div class="new-text-head">
        <h4>{T.wiki.parts.body}</h4>
        <button
          type="button"
          class="linkish"
          aria-pressed={raw ? 'true' : 'false'}
          onClick={() => setRaw(!raw)}
        >
          {raw ? w.asRead : w.asWritten}
        </button>
      </div>
      {raw ? (
        <BodyLines lines={text.split('\n').map((x) => ({ kind: 'added' as const, text: x }))} />
      ) : (
        <>
          <Unseen text={text} shown={body} />
          <div
            class="prose added-text"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(body, { slug, links: [], review: true }) }}
          />
        </>
      )}
    </div>
  )
}

export function PartCard({
  slug,
  p,
  entries,
  open,
  seen,
  several,
  onToggle,
  onSeen,
  nameOf,
}: {
  slug: string
  p: Part
  entries: SourceEntry[]
  open: boolean
  seen: boolean
  several: boolean
  onToggle: (open: boolean) => void
  onSeen: (seen: boolean) => void
  // How another part of the change is called.
  nameOf: (part: number) => string
}) {
  const id = `part-${p.part}`
  const title = partTitle(p)
  const what = whatOf(p)
  const fields = p.fields.filter((f) => !f.purged)
  const text = p.diff && p.diff !== 'purged' ? sidesOf(p.diff) : null
  const body =
    p.diff === 'purged' ? (
      <p class="note">{w.purgedDiff}</p>
    ) : text && p.created ? (
      <NewText slug={slug} text={text.b} />
    ) : text ? (
      <div class="diff-part" data-field="body">
        <h4>{T.wiki.parts.body}</h4>
        <BodyDiff {...text} fold />
      </div>
    ) : null
  return (
    <article
      class={`part-card${seen ? ' seen' : ''}`}
      aria-labelledby={`${id}-title`}
      data-open={open ? '' : undefined}
      data-part={p.part}
      id={id}
    >
      <div class="part-head">
        <h3 id={`${id}-title`}>
          <button
            type="button"
            class="part-toggle"
            data-part-toggle={p.part}
            aria-expanded={open ? 'true' : 'false'}
            aria-controls={`${id}-body`}
            onClick={() => onToggle(!open)}
          >
            <Icon name="chevron" size={16} class="part-chevron" />
            <span class="part-name">
              <span class="part-title">{title}</span>
              {title === p.address ? null : <span class="part-address mono">{p.address}</span>}
            </span>
          </button>
        </h3>
        <span class="part-facts">
          {p.created ? <span class="tag">{w.created}</span> : null}
          {p.state === 'undone' ? <span class="tag">{w.partUndone}</span> : null}
          <Size p={p} />
        </span>
        {several ? (
          <label class="part-seen">
            <input
              type="checkbox"
              checked={seen}
              onChange={(e) => onSeen((e.currentTarget as HTMLInputElement).checked)}
            />
            <span>
              {w.seen}
              <span class="sr-only">: {title}</span>
            </span>
          </label>
        ) : null}
      </div>
      {open ? (
        <div class="part-body" id={`${id}-body`}>
          <p class="meta part-meta">
            <a href={pageHref(slug, p.address)}>{w.openPage}</a>
            {' · '}
            {w.revisions(p.revisionBefore, p.revisionAfter)}
            {p.dependsOn.length ? <> · {w.needs(p.dependsOn.map(nameOf))}</> : null}
          </p>
          {what ? <p class="op-what">{what}</p> : null}
          {p.operation?.reason ? <p class="op-why">{w.why(inSight(p.operation.reason))}</p> : null}
          {p.created ? (
            <Holds fields={fields} entries={entries} />
          ) : (
            <Fields fields={fields} entries={entries} />
          )}
          {body}
          {body || fields.length || what ? null : <p class="muted small">{w.noDiff}</p>}
        </div>
      ) : null}
    </article>
  )
}
