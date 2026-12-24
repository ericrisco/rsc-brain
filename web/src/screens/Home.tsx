// Home (spec B6 «Home: mis cerebros», T014). Who: anyone signed in. Job: see my brains at a glance and
// open one; for whoever may, create one; for anyone, connect an agent. Done when: the brain is open, or
// the next step is clear. A card per brain says what it is for, my role, its size, what waits for
// review and when it last moved (G7). Empty, it is never a dead end: whoever may create brains gets the
// first three steps with real actions; anyone else learns who adds people to brains. An administrator
// still alone in the installation is offered to invite people until someone joins.
import { Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { ago, homeTotals } from '../lib/brains.ts'
import { brainTone, waiting as countPending, matches, pins, toggleStar } from '../lib/directory.ts'
import { firstPersonAlone } from '../lib/people.ts'
import { formatNumber } from '../locale.ts'
import { branding, justDeleted, justJoined, justSetUp, type Me, me, online } from '../session.ts'
import { connectHref, createOpen } from '../shell/dialogs.ts'
import { useSignOut } from '../shell/signOut.ts'
import { localizeMessage, T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { CopyButton } from '../ui/CopyButton.tsx'
import { LocalOnly } from '../ui/LocalOnly.tsx'
import { SectionHead } from '../ui/Section.tsx'
import { viewState } from '../ui/state.ts'
import { ErrorState, Skeleton } from '../ui/states.tsx'

export type Stats = {
  pages: number
  entries: number
  uncompiled: number
  conflicts: number
  pendingProposals: number
  // Changes no person reviewed yet (spec learning-memory A2); older servers do not send it.
  pendingReview?: number
  lastActivityAt: string | null
}
export type BrainRow = {
  slug: string
  name: string
  purpose: string
  status: string
  role: string
  stats: Stats
  notifyProposals: boolean
}

export const brainsResource = () =>
  resource<{ brains: BrainRow[] }>('brains', () => api.call<{ brains: BrainRow[] }>('brains'))

type Account = { id: string; kind: string; status: string }
// Who else is in the installation (administration only): Home offers to invite until someone joins.
export const accountsResource = () =>
  resource<{ accounts: Account[] }>('admin:accounts', () => api.call<{ accounts: Account[] }>('accounts'))

type Kit = {
  agents: Array<{ id: string; signIn: { note: string; blocks: Array<{ text: string }> } | null }>
}
const kitResource = () =>
  resource<Kit>('connect:claude-code', () => api.call<Kit>('connect', { query: { agent: 'claude-code' } }))

function ConnectCommand() {
  const r = kitResource()
  const signIn = r.data.value?.agents.find((a) => a.id === 'claude-code')?.signIn
  const command = signIn?.blocks[0]?.text
  if (command && signIn) {
    return (
      <>
        <pre class="command">
          <code>
            {/* One line per command (each starts its own row); a long one wraps at its spaces, a word only
                where it is wider than the box. The copy is the command itself, whatever is shown. */}
            {command.split('\n').map((line, n, all) => (
              <span key={n} class="line">
                {line.split(' ').map((w, i) => (
                  <Fragment key={i}>
                    {i ? ' ' : ''}
                    <span class="word">{w}</span>
                  </Fragment>
                ))}
                {/* The text of the block is still the command: a selection copies its line break. */}
                {n < all.length - 1 ? '\n' : ''}
              </span>
            ))}
          </code>
        </pre>
        <div class="actions">
          <CopyButton text={command} label={T.home.copyCommand} />
          <a class="button quiet" href={connectHref(null)}>
            {T.home.otherAgents}
          </a>
        </div>
        <p class="how">{localizeMessage(signIn.note)}</p>
      </>
    )
  }
  if (r.error.value) {
    return (
      <p class="how" role="alert">
        {r.error.value.message} {r.error.value.howToProceed}
      </p>
    )
  }
  return <Skeleton rows={1} />
}

function GetStarted({ who }: { who: Me }) {
  return (
    <section class="state next" data-state="empty" aria-labelledby="start-title">
      <h2 id="start-title">{T.home.startTitle}</h2>
      <p>{T.home.startLead}</p>
      <ol class="steps">
        <li>
          <p>{T.home.startCreate}</p>
          <Button kind="primary" onClick={() => (createOpen.value = true)}>
            {T.create.open}
          </Button>
        </li>
        {who.account.canInvite ? (
          <li>
            <p>{T.home.startInvite(branding().data.value?.canSendMail !== false)}</p>
            <a class="button" href="/people">
              {T.home.invite}
            </a>
            {branding().data.value?.localOnly ? <LocalOnly /> : null}
          </li>
        ) : null}
        <li>
          <p>{T.home.startConnect}</p>
          <ConnectCommand />
        </li>
      </ol>
      <a href={T.home.readmeUrl} target="_blank" rel="noopener noreferrer">
        {T.home.readme}
      </a>
    </section>
  )
}

function NotInAny({ who }: { who: Me }) {
  const { signOut, leaving, failed } = useSignOut()
  const email = who.account.email
  return (
    <section class="state" data-state="empty" aria-labelledby="empty-title">
      <h2 id="empty-title">{T.home.emptyTitle}</h2>
      <p>{T.home.emptyLead}</p>
      {email ? (
        <>
          <p class="how">{T.home.emptyAsk}</p>
          <p>
            <strong>{email}</strong>
          </p>
          <CopyButton text={email} label={T.home.copyEmail} />
        </>
      ) : null}
      <p class="how">{T.home.wrongAccount}</p>
      <Button onClick={() => void signOut()} pending={leaving} pendingLabel={T.shell.signingOut}>
        {T.shell.signOut}
      </Button>
      {failed ? <p role="alert">{T.shell.signOutFailed}</p> : null}
    </section>
  )
}

// Shown to an administrator while nobody else is in the installation.
function InvitePanel() {
  const r = accountsResource()
  // Someone may have joined since this list was loaded.
  useFresh(r)
  const accounts = r.data.value?.accounts
  if (!accounts || !firstPersonAlone(accounts)) return null
  return (
    <section class="callout" aria-label={T.home.inviteTitle}>
      <div>
        <h2>{T.home.inviteTitle}</h2>
        <p class="muted">{T.home.inviteLead(branding().data.value?.canSendMail !== false)}</p>
        {branding().data.value?.localOnly ? <LocalOnly /> : null}
      </div>
      <a class="button" href="/people">
        {T.home.invite}
      </a>
    </section>
  )
}

// A brain's card: its name, its role, what it holds and what waits; the whole card opens the brain.
function Card({ b }: { b: BrainRow }) {
  const waiting = b.stats.pendingProposals
  const changes = b.role === 'curator' ? (b.stats.pendingReview ?? 0) : 0
  const when = ago(b.stats.lastActivityAt)
  return (
    <li class={b.status === 'archived' ? 'card archived' : 'card'}>
      <div class="card-head">
        <span aria-hidden="true" class="brain-mark" data-brain-tone={brainTone(b.slug)}>
          {b.name.slice(0, 2).toUpperCase()}
        </span>
        <div class="brain-identity">
          <a class="name" href={`/b/${encodeURIComponent(b.slug)}`}>
            {b.name}
          </a>
          <p class="purpose">{b.purpose || <span class="muted">{T.brain.noPurpose}</span>}</p>
        </div>
      </div>
      <div class="directory-role">
        <span>{T.invite.role[b.role] ?? b.role}</span>
        {b.status === 'archived' ? <span class="tag">{T.home.archived}</span> : null}
      </div>
      <p class="meta card-size">{T.home.size(b.stats.pages, b.stats.entries)}</p>
      {/* «Nothing to review» only when nothing is, in either queue. */}
      <p class={waiting && b.role === 'curator' ? 'review' : 'meta'} hidden={!waiting && changes > 0}>
        {!waiting ? (
          T.home.nothingToReview
        ) : b.role === 'curator' ? (
          // To the brain's inbox: what waits is one click away.
          <a class="review-link" href={`/b/${encodeURIComponent(b.slug)}/proposals`}>
            {T.home.toReview(waiting)}
          </a>
        ) : (
          T.home.waiting(waiting)
        )}
      </p>
      {changes ? (
        <p class="review">
          <a class="review-link" href={`/b/${encodeURIComponent(b.slug)}/review-later`}>
            {T.home.awaitingReview(changes)}
          </a>
        </p>
      ) : null}
      <p class="meta last-active">{when ? T.home.lastActivity(when) : T.home.noActivity}</p>
      <button
        type="button"
        class="star-brain"
        aria-label={`${T.desk.star}: ${b.name}`}
        aria-pressed={pins.value.stars.includes(b.slug)}
        onClick={() => toggleStar(b.slug)}
      >
        <svg
          aria-hidden="true"
          width="19"
          height="19"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="1.8"
          fill="none"
        >
          <path d="M12 2l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z" />
        </svg>
      </button>
    </li>
  )
}

// The brains in use at a glance, summed: how many, how big, and what waits for me.
function Totals({ brains }: { brains: BrainRow[] }) {
  const h = T.home
  const t = homeTotals(brains)
  const allWaiting = brains.reduce((n, b) => n + countPending(b), 0)
  const items: Array<readonly [string, number, (string | undefined)?]> = [
    [h.totalBrains, t.brains],
    [h.totalPages, t.pages],
    [h.totalEntries, t.entries],
    [h.totalToReview, allWaiting, allWaiting ? '/review' : undefined],
  ]
  return (
    <section aria-label={h.totals} class="home-tiles card pad">
      <SectionHead title={h.totalsTitle} about={h.totalsAbout} />
      <ul class="tiles">
        {items.map(([label, n, href]) => (
          <li key={label}>
            {href ? (
              <a href={href}>
                <span class="tile-label">{label}</span>
                <span class="tile-n">{formatNumber(n)}</span>
              </a>
            ) : (
              <>
                <span class="tile-label">{label}</span>
                <span class="tile-n">{formatNumber(n)}</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function Directory({ brains }: { brains: BrainRow[] }) {
  const w = T.desk
  const [term, search] = useState(''),
    [role, choose] = useState(''),
    [sort, order] = useState('order'),
    [tab, select] = useState('all')
  const list = brains.filter(
    (b) => (!role || role === b.role) && matches([b.name, b.slug, b.purpose].join(' '), term),
  )
  const groups = {
    all: list,
    pending: list.filter(countPending),
    stars: list.filter((b) => pins.value.stars.includes(b.slug)),
    archived: list.filter((b) => b.status === 'archived'),
  }
  const rows = groups[tab as keyof typeof groups]
  if (sort === 'pending') rows.sort((a, b) => countPending(b) - countPending(a))
  if (sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name))
  if (sort === 'activity')
    rows.sort((a, b) => (b.stats.lastActivityAt ?? '').localeCompare(a.stats.lastActivityAt ?? ''))
  return (
    <section class="directory" aria-label={T.home.title}>
      <div class="directory-tools">
        <input
          class="input"
          type="search"
          aria-label={w.find}
          placeholder={w.find}
          value={term}
          onInput={(e) => search(e.currentTarget.value)}
        />
        <select
          class="input"
          value={role}
          aria-label={w.role}
          onChange={(e) => choose(e.currentTarget.value)}
        >
          <option value="">{w.role}</option>
          {[...new Set(brains.map((b) => b.role))].map((r) => (
            <option key={r} value={r}>
              {T.invite.role[r] ?? r}
            </option>
          ))}
        </select>
        <select class="input" aria-label={w.sort} value={sort} onChange={(e) => order(e.currentTarget.value)}>
          {(['order', 'name', 'activity', 'pending'] as const).map((k) => (
            <option value={k} key={k}>
              {w[k]}
            </option>
          ))}
        </select>
      </div>
      <div class="desk-tabs">
        {(['all', 'pending', 'stars', 'archived'] as const).map((k) => (
          <button type="button" aria-pressed={tab === k} key={k} onClick={() => select(k)}>
            {w[k]} · {groups[k].length}
          </button>
        ))}
      </div>
      {rows.length ? (
        <>
          <div class="directory-columns" aria-hidden="true">
            <span>{w.name}</span>
            <span>{T.home.role}</span>
            <span>{T.home.totalPages}</span>
            <span>{w.pending}</span>
            <span>{w.activity}</span>
            <span />
          </div>
          <ul class="cards">
            {rows.map((b) => (
              <Card key={b.slug} b={b} />
            ))}
          </ul>
        </>
      ) : (
        <p role="status">
          {w.none}{' '}
          <button
            class="linkish"
            type="button"
            onClick={() => {
              search('')
              choose('')
              select('all')
            }}
          >
            {w.reset}
          </button>
        </p>
      )}
    </section>
  )
}
export function Home() {
  const r = brainsResource()
  const who = me().data.value
  const data = r.data.value
  // "rsc-brain is set up." is said once, on the first home after the setup.
  const [setUp] = useState(() => justSetUp.value)
  // "Welcome — you joined …" is said once, on the first home after accepting an invitation.
  const [joined] = useState(() => justJoined.value)
  // "Growth was deleted." is said once, on the home the settings lead to after deleting it.
  const [deleted] = useState(() => justDeleted.value)
  useEffect(() => {
    justSetUp.value = false
    justJoined.value = null
    justDeleted.value = null
  }, [])
  const state = viewState({
    loading: r.loading.value,
    data,
    error: r.error.value,
    online: online.value,
    isEmpty: (d) => d.brains.length === 0,
  })
  const canCreate = who?.account.canCreateBrains === true
  return (
    <>
      <div class="title-row">
        <div class="title-group">
          <h1 class="title">{T.home.title}</h1>
          {data?.brains.length ? <span class="meta">{T.home.count(data.brains.length)}</span> : null}
        </div>
        <div class="actions">
          <a class="button secondary" href={connectHref(null)}>
            {T.connect.open}
          </a>
          {canCreate && state === 'ready' ? (
            <Button kind="primary" onClick={() => (createOpen.value = true)}>
              {T.create.open}
            </Button>
          ) : null}
        </div>
      </div>
      {setUp ? (
        <p class="alert ok" role="status">
          <span class="kind">{T.kind.done}</span>
          <span>{T.home.setUp}</span>
        </p>
      ) : null}
      {deleted ? (
        <p class="alert ok" role="status">
          <span class="kind">{T.kind.done}</span>
          <span>{T.settings.deleted(deleted)}</span>
        </p>
      ) : null}
      {joined ? (
        <p class="alert ok" role="status">
          <span class="kind">{T.kind.done}</span>
          <span>{T.home.welcome(joined)}</span>
        </p>
      ) : null}
      {state === 'loading' ? <Skeleton rows={3} /> : null}
      {state === 'error' || state === 'offline' || state === 'forbidden' ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : null
      ) : null}
      {state === 'empty' && who ? canCreate ? <GetStarted who={who} /> : <NotInAny who={who} /> : null}
      {state === 'ready' && data ? (
        <>
          {who?.account.isAdmin ? <InvitePanel /> : null}
          <details class="directory-totals">
            <summary>{T.home.totalsTitle}</summary>
            <Totals brains={data.brains} />
          </details>
          <Directory brains={data.brains} />
        </>
      ) : null}
    </>
  )
}
