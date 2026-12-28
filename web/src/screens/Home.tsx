// Home (spec B6 «Home: mis cerebros», T014). Who: anyone signed in. Job: see my brains at a glance and
// open one; for whoever may, create one; for anyone, connect an agent. Done when: the brain is open, or
// the next step is clear. It greets with what waits and how today goes; each brain draws itself from its own
// data, and its card says what it is for, my role, its size and its use (spec home-brains). Empty, it is never
// a dead end: whoever may create brains gets the first three steps with real actions; anyone else learns who
// adds people to brains. An administrator still alone in the installation is offered, at the foot, to invite
// people until someone joins or they close it.
import { Fragment } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../api/client.ts'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { ago } from '../lib/brains.ts'
import { matches, waiting } from '../lib/directory.ts'
import { browserStore, type HomeData, type Kept, keep, readKept } from '../lib/home.ts'
import { firstPersonAlone } from '../lib/people.ts'
import {
  branding,
  justDeleted,
  justJoined,
  justNotGiven,
  justSetUp,
  type Me,
  me,
  online,
} from '../session.ts'
import { connectHref, createOpen } from '../shell/dialogs.ts'
import { useSignOut } from '../shell/signOut.ts'
import { localizeMessage, T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { CopyButton } from '../ui/CopyButton.tsx'
import { Icon } from '../ui/icons.tsx'
import { LocalOnly } from '../ui/LocalOnly.tsx'
import { Newborn } from '../ui/Portrait.tsx'
import { viewState, writeBlocked } from '../ui/state.ts'
import { ErrorState, Skeleton } from '../ui/states.tsx'
import { Told } from '../ui/Told.tsx'
import { type Meaning, meaningResource } from './admin/Meaning.tsx'
import { Brains, Greeting } from './home/Brains.tsx'

export type Stats = {
  pages: number
  entries: number
  uncompiled: number
  conflicts: number
  pendingProposals: number
  pendingReview: number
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

// What each brain draws of itself, and the latest in all of them (spec home-brains): asked beside the list, which shows
// the names meanwhile.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const homeResource = () =>
  resource<HomeData>('home', () => api.call<HomeData>('home', { query: { tz: zone } }))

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
            <a class="button" href="/people?invite=1">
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

// What had the keyboard went with its panel: it goes to the title, unless the person is already at something else.
const keepKeyboard = () =>
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('h1')?.focus()
  })

// Shown to an administrator until somebody decides about search by meaning: the installations made before the setup asked for
// it, and those that rsc-factory set up (spec learning-memory D4). It never goes on by itself.
function MeaningPanel() {
  const r = meaningResource()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const m = r.data.value
  if (!m || m.enabled || m.decided !== false) return null
  const later = async () => {
    if (pending) return
    setPending(true)
    try {
      // Another administrator may have turned it on since this was loaded: then this is no answer, and must not turn it off.
      const now = await api.call<Meaning>('meaning')
      r.data.value = now.decided === false ? await api.call<Meaning>('meaningOff') : now
      setError(null)
      keepKeyboard()
    } catch (e) {
      // Still not decided: the panel stays, and says why.
      setError(e as ApiError)
    }
    setPending(false)
  }
  return (
    <section class="callout home-offer" aria-label={T.home.meaningTitle}>
      <div>
        <h2>{T.home.meaningTitle}</h2>
        <p class="muted">{T.home.meaningLead}</p>
        {error ? (
          <div class="alert" role="alert">
            <span class="kind">{T.kind.problem}</span>
            <span>{error.message}</span>
            <span class="muted">{error.howToProceed}</span>
            <div class="actions">
              <Button pending={pending} pendingLabel={T.states.pending} onClick={() => void later()}>
                {T.states.tryAgain}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      <div class="actions">
        <a class="button" href="/admin/meaning">
          {T.home.meaningOpen}
        </a>
        <Button
          kind="quiet"
          pending={pending}
          pendingLabel={T.states.pending}
          blocked={writeBlocked({ online: online.value, pending: false })}
          onClick={() => void later()}
        >
          {T.setup.meaning.later}
        </Button>
      </div>
    </section>
  )
}

// Shown to an administrator while nobody else is in the installation, at the foot, until they close it.
function InvitePanel({ onClose }: { onClose: () => void }) {
  const r = accountsResource()
  // Someone may have joined since this list was loaded.
  useFresh(r)
  const accounts = r.data.value?.accounts
  if (!accounts || !firstPersonAlone(accounts)) return null
  return (
    <section class="callout home-offer" aria-label={T.home.inviteTitle}>
      <div>
        <h2>{T.home.inviteTitle}</h2>
        <p class="muted">{T.home.inviteLead(branding().data.value?.canSendMail !== false)}</p>
        {branding().data.value?.localOnly ? <LocalOnly /> : null}
      </div>
      <div class="actions">
        <a class="button" href="/people?invite=1">
          {T.home.invite}
        </a>
        <Button kind="quiet" onClick={onClose}>
          {T.home.closeInvite}
        </Button>
      </div>
    </section>
  )
}

function Directory({
  brains,
  pinned,
  onPin,
}: {
  brains: BrainRow[]
  pinned: string[]
  onPin: (slug: string) => void
}) {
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
    pending: list.filter((b) => waiting(b) > 0),
    stars: list.filter((b) => pinned.includes(b.slug)),
    archived: list.filter((b) => b.status === 'archived'),
  }
  const rows = [...groups[tab as keyof typeof groups]]
  if (sort === 'pending') rows.sort((a, b) => waiting(b) - waiting(a))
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
            <span>{T.overview.pagesCol}</span>
            <span>{w.pending}</span>
            <span>{w.activity}</span>
            <span />
          </div>
          <ul class="cards">
            {rows.map((b) => {
              const count = waiting(b)
              const when = ago(b.stats.lastActivityAt)
              return (
                <li key={b.slug}>
                  <div class="card-head">
                    <span class="brain-mark" aria-hidden="true">
                      {b.name.slice(0, 2).toUpperCase()}
                    </span>
                    <div class="brain-identity">
                      <a class="name" href={`/b/${encodeURIComponent(b.slug)}`}>
                        {b.name}
                      </a>
                      <p class="purpose">{b.purpose}</p>
                    </div>
                  </div>
                  <p class="directory-role">{T.invite.role[b.role] ?? b.role}</p>
                  <p>
                    {b.stats.pages} {T.home.pages(b.stats.pages)}
                  </p>
                  <p class="review">
                    {count ? (
                      <a class="review-link" href={`/b/${encodeURIComponent(b.slug)}/proposals`}>
                        {T.home.toReview(count)}
                      </a>
                    ) : (
                      T.home.nothingToReview
                    )}
                  </p>
                  <p class="last-active">{when ? T.home.lastActivity(when) : T.home.noActivity}</p>
                  <button
                    class="star-brain"
                    type="button"
                    aria-label={`${T.desk.star}: ${b.name}`}
                    aria-pressed={pinned.includes(b.slug) ? 'true' : 'false'}
                    onClick={() => onPin(b.slug)}
                  >
                    <Icon name="pin" size={18} />
                  </button>
                </li>
              )
            })}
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
  const [notGiven] = useState(() => justNotGiven.value)
  // "Growth was deleted." is said once, on the home the settings lead to after deleting it.
  const [deleted] = useState(() => justDeleted.value)
  useEffect(() => {
    justSetUp.value = false
    justJoined.value = null
    justNotGiven.value = null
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
  const h = homeResource()
  useFresh(h)
  // As fresh as the figures of the cards: asked for again each time those come.
  const seen = useRef(data)
  useEffect(() => {
    if (data === seen.current) return
    if (seen.current && !h.loading.value) void h.reload()
    seen.current = data
  }, [data])
  const account = who?.account.id ?? ''
  const [kept, setKept] = useState(() => readKept(browserStore(), account))
  const save = (k: Kept) => {
    setKept(k)
    keep(browserStore(), account, k)
  }
  const pin = (slug: string) =>
    save({
      ...kept,
      pins: kept.pins.includes(slug) ? kept.pins.filter((p) => p !== slug) : [...kept.pins, slug],
    })
  return (
    <>
      <div class="title-row home-head">
        <Greeting
          name={who?.account.name ?? ''}
          brains={state === 'ready' ? data?.brains : undefined}
          homes={h.data.value?.brains}
        />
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
      {notGiven ? (
        <p class="alert warn" role="alert">
          <span class="kind">{T.kind.warning}</span>
          <span>
            {T.home.notGiven(
              [
                ...(notGiven.isAdmin ? [T.home.givesAdmin] : []),
                ...(notGiven.canCreateBrains ? [T.home.givesCreate] : []),
                ...notGiven.brains,
              ].join(', '),
            )}{' '}
            {notGiven.ask.length ? T.home.notGivenAsk(notGiven.ask.join(', ')) : T.home.notGivenAskAny}
          </span>
        </p>
      ) : null}
      {who ? <Told /> : null}
      {state === 'loading' ? <Skeleton rows={3} /> : null}
      {state === 'error' || state === 'offline' || state === 'forbidden' ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : null
      ) : null}
      {state === 'empty' && who ? (
        <div class="home-start">
          <div class="portrait">
            <div class="sky" aria-hidden="true">
              <Newborn slug={account} />
            </div>
          </div>
          {canCreate ? <GetStarted who={who} /> : <NotInAny who={who} />}
        </div>
      ) : null}
      {state === 'ready' && data ? (
        <>
          <Brains
            brains={data.brains}
            home={h.data.value}
            failed={h.data.value === undefined && h.error.value !== undefined}
            onRetry={() => void h.reload()}
            pins={kept.pins}
            onPin={pin}
          />
          <Directory brains={data.brains} pinned={kept.pins} onPin={pin} />
          {who?.account.isAdmin && !kept.inviteClosed ? (
            <InvitePanel
              onClose={() => {
                save({ ...kept, inviteClosed: true })
                keepKeyboard()
              }}
            />
          ) : null}
          {who?.account.isAdmin ? <MeaningPanel /> : null}
        </>
      ) : null}
    </>
  )
}
