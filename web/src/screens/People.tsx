// The people manager (spec rsc-brain-people-manager). Who: whoever administers the installation, or curates a brain.
// Jobs, daily: find a person, see what they and their agents reach, change it, bring someone in, cut someone off. Done
// when the panel says so, in words, without having left the list. Risks: a curator learning of a brain that is not
// theirs (the server sends them nothing of it: src/domain/people.ts); an installation without an administrator or a
// brain without a curator (refused by the server, and said before anyone tries); a link that gives access (it lives
// only in this screen's memory). What is picked and filtered is in the address, so Back and a shared link work.
import { useEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import type { ApiError } from '../api/client.ts'
import { useFresh } from '../api/fresh.ts'
import { forget } from '../api/resource.ts'
import { ago } from '../lib/brains.ts'
import { takeLeftAdmin } from '../lib/flags.ts'
import {
  counts,
  type Filters,
  forAddress,
  found,
  type InBrain,
  isNobodys,
  type Managed,
  managesPeople,
  type Order,
  ordered,
  type Row,
  rowsOf,
  withoutCurator,
} from '../lib/people.ts'
import { formatNumber } from '../locale.ts'
import { type Me, me } from '../session.ts'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Icon } from '../ui/icons.tsx'
import { ErrorState, FormAlert, Skeleton } from '../ui/states.tsx'
import { blocked } from './admin/parts.tsx'
import { brainsResource } from './Home.tsx'
import { ImportedAuthors } from './people/Authors.tsx'
import { changed, invitationsResource, peopleResource } from './people/data.ts'
import { type Draft, emptyDraft, InvitePanel, type Made } from './people/Invite.tsx'
import { InvitedPanel } from './people/Invited.tsx'
import { type Late, LateNote, type Note, Noted, NotRead } from './people/late.tsx'
import { type Links, useLinks } from './people/links.tsx'
import { PersonPanel } from './people/Person.tsx'
import { Avatar, BrainChip, StateMark } from './people/parts.tsx'
import { canUndo, type Undo, UndoButton, undo, undoneText } from './people/Undo.tsx'

const P = T.people

// How many rows are drawn at first and by each «Show more»; what is sought is sought among all.
const PAGE = 50
const CHIPS = 3
const KEYS = ['q', 'brain', 'role', 'state', 'who', 'invite'] as const
type Asked = Record<(typeof KEYS)[number], string>

// What the address asks for. `set` changes it in place; `push` adds a step, so Back closes what it opened.
function useAsked(): { at: Asked; set: (change: Partial<Asked>, push?: boolean) => void } {
  const { path, query, route } = useLocation()
  const at = Object.fromEntries(KEYS.map((k) => [k, query[k] ?? ''])) as Asked
  return {
    at,
    set: (change, push = false) => {
      // On the address there is, not on the one this was drawn with: an answer comes when they may have moved on.
      if ((location.pathname.replace(/\/+$/, '') || '/') !== path) return
      const now = new URLSearchParams(location.search)
      const next = { ...Object.fromEntries(KEYS.map((k) => [k, now.get(k) ?? ''])), ...change } as Asked
      const qs = new URLSearchParams(KEYS.flatMap((k) => (next[k] ? [[k, next[k]]] : []))).toString()
      route(qs ? `${path}?${qs}` : path, !push)
    },
  }
}

function Chips({ brains, first }: { brains: InBrain[]; first: string }) {
  if (!brains.length) return <span class="meta">{P.noBrain}</span>
  // The brain one is looking at comes first, whatever its name.
  const list = first
    ? [...brains].sort((a, b) => Number(b.slug === first) - Number(a.slug === first))
    : brains
  // One left over is shown, not counted: «+1» takes the place of its name.
  const shown = list.length === CHIPS + 1 ? list : list.slice(0, CHIPS)
  const more = list.length - shown.length
  return (
    <span class="chips-line">
      {shown.map((b) => (
        <BrainChip key={b.slug} b={b} />
      ))}
      {more ? (
        <span
          class="chip-more"
          title={list
            .slice(shown.length)
            .map((b) => b.name)
            .join(', ')}
        >
          <span aria-hidden="true">{P.moreBrains(more)}</span>
          <span class="sr-only">{P.moreBrainsSay(more)}</span>
        </span>
      ) : null}
    </span>
  )
}

function PersonRow({
  row,
  brain,
  admin,
  picked,
  onOpen,
}: {
  row: Row
  brain: string
  admin: boolean
  picked: boolean
  onOpen: () => void
}) {
  const inv = row.invitation
  const seen = inv
    ? row.state !== 'expired' && inv.linkEnded
      ? P.toSendAgain
      : (row.state === 'expired' ? P.since : P.until)(T.date(inv.expiresAt))
    : (ago(row.lastSeenAt) ?? P.never)
  return (
    <tr data-row={row.id} data-state={row.state} aria-selected={picked ? 'true' : undefined} onClick={onOpen}>
      <th scope="row" class="cell-who">
        <div class="person-cell">
          <Avatar row={row} />
          <span class="who-text">
            <span class="who-line">
              <button type="button" class="who-name" id={`open-${row.id}`}>
                {row.name}
              </button>
              {row.you ? <span class="tag">{P.you}</span> : null}
              {row.rights?.isAdmin ? (
                <span class="who-right" title={P.rightAdmin}>
                  <Icon name="admin" size={18} />
                  <span class="sr-only">{P.rightAdmin}</span>
                </span>
              ) : null}
            </span>
            {row.kind === 'service' ? (
              <span class="meta">{P.service}</span>
            ) : row.email && row.kind === 'person' ? (
              <>
                <span class="meta">{row.email}</span>
                {row.unconfirmed || row.toConfirm ? (
                  <span class="who-line">
                    <span class="tag">{isNobodys(row.email) ? P.noEmail : P.unconfirmed}</span>
                  </span>
                ) : null}
              </>
            ) : inv ? (
              <span class="meta">{P.invitedLead(inv.invitedBy, ago(inv.createdAt) ?? '')}</span>
            ) : null}
          </span>
        </div>
      </th>
      <td class="cell-brains">
        <Chips brains={row.brains} first={brain} />
      </td>
      {admin ? (
        <td class="cell-rights">
          {row.rights?.isAdmin ? (
            <span class="right-admin">
              <Icon name="admin" size={18} />
              {P.rightAdmin}
            </span>
          ) : row.rights?.canCreateBrains ? (
            P.rightCreates
          ) : (
            <>
              <span class="meta" aria-hidden="true">
                –
              </span>
              <span class="sr-only">{P.rightNone}</span>
            </>
          )}
        </td>
      ) : null}
      <td class="cell-seen">{seen}</td>
      <td class="cell-state">
        <StateMark row={row} />
      </td>
    </tr>
  )
}

function Toolbar({
  at,
  set,
  rows,
  managed,
  find,
  setFind,
}: {
  at: Asked
  set: (c: Partial<Asked>) => void
  rows: Row[]
  managed: Managed
  find: string
  setFind: (q: string) => void
}) {
  const n = counts(rows, { ...at, q: find })
  const admin = managed.scope === 'installation'
  return (
    <div class="people-tools">
      <div class="people-find">
        <Icon name="search" size={20} />
        <input
          type="search"
          id="people-find"
          aria-label={P.find}
          placeholder={P.find}
          value={find}
          autocomplete="off"
          onInput={(e) => {
            setFind(e.currentTarget.value)
            set({ q: forAddress(e.currentTarget.value) })
          }}
        />
      </div>
      {managed.brains.length > 1 ? (
        <select
          aria-label={P.filterBrain}
          value={at.brain}
          onChange={(e) => set({ brain: e.currentTarget.value })}
        >
          <option value="">{P.anyBrain}</option>
          {managed.brains.map((b) => (
            <option key={b.slug} value={b.slug}>
              {b.name}
            </option>
          ))}
        </select>
      ) : null}
      <select
        aria-label={P.filterRole}
        value={at.role}
        onChange={(e) => set({ role: e.currentTarget.value })}
      >
        <option value="">{P.anyRole}</option>
        {(['curator', 'contributor', 'reader'] as const).map((r) => (
          <option key={r} value={r}>
            {P.roleNames[r]}
          </option>
        ))}
        {admin ? <option value="admin">{P.roleAdmin}</option> : null}
        <option value="service">{P.roleService}</option>
      </select>
      {/* biome-ignore lint/a11y/useSemanticElements: four buttons in a row of tools, not a part of a form */}
      <div class="state-picker" role="group" aria-label={P.filterState}>
        {(['', 'active', 'invited', 'removed'] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={at.state === s ? 'true' : 'false'}
            onClick={() => set({ state: s })}
          >
            {P.states[s || 'all']} <span class="count">{formatNumber(n[s])}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

// Whose panel is open by now, by the address: their id, or «invite».
function panelNow(): string {
  const q = new URLSearchParams(location.search)
  return q.get('invite') ? 'invite' : (q.get('who') ?? '')
}

function Manager({ who, managed }: { who: Me; managed: Managed }) {
  const { at, set } = useAsked()
  const inv = invitationsResource()
  useFresh(inv)
  const links: Links = useLinks()
  const [draft, setDraft] = useState<Draft>(() => emptyDraft())
  const [made, setMade] = useState<Made | null>(null)
  const [order, setOrder] = useState<Order>('name')
  const [land, setLand] = useState(at.who || at.invite ? 1 : 0)
  const [gone, setGoneText] = useState<string | null>(null)
  const goneAt = useRef<HTMLParagraphElement>(null)
  const [undoing, setUndoing] = useState<Undo | null>(null)
  const [undoBusy, setUndoBusy] = useState(false)
  const [undoError, setUndoError] = useState<ApiError | null>(null)
  const setGone = (text: string | null, back: Undo | null = null) => {
    setGoneText(text)
    setUndoing(back)
    setUndoError(null)
  }
  const [note, setNote] = useState<Note | null>(null)
  const late: Late = {
    say: (text, back = null) => (panelNow() ? setNote({ text }) : setGone(text, back)),
    fail: (who, e) => setNote({ error: { message: `${who}: ${e.message}`, howToProceed: e.howToProceed } }),
  }
  // Whoever is not in the list any more: said over it, and the keyboard goes there, unless they are at the list already.
  // Only their own panel closes.
  const wentAway = (id: string, text: string, back: Undo | null = null) => {
    if (panelNow() !== id) return late.say(text, back)
    const atList = document.activeElement?.closest('.people-list')
    set({ who: '' })
    setGone(text, back)
    if (!atList) requestAnimationFrame(() => goneAt.current?.focus())
  }
  const bringBack = async (u: Undo) => {
    if (undoBusy) return
    setUndoBusy(true)
    try {
      await undo(u)
      await changed(false)
      if (panelNow()) late.say(undoneText(u))
      else {
        setGone(undoneText(u))
        requestAnimationFrame(() => goneAt.current?.focus())
      }
    } catch (e) {
      setGone(null)
      if (panelNow()) late.fail(u.who, e as ApiError)
      else setUndoError(e as ApiError)
      await changed(false)
    } finally {
      setUndoBusy(false)
    }
  }
  const admin = managed.scope === 'installation'
  const canInvite = who.account.canInvite
  const all = rowsOf(managed, inv.data.value ?? [], who.account.id)
  const people = all.filter((r) => r.kind === 'person').length
  const services = all.filter((r) => r.kind === 'service').length
  const waiting = all.length - people - services
  const alone = all.length === 1
  // What is typed is found at once and written in the address too, so coming back finds it again; an email is not
  // written there, and one that comes in it is taken out.
  const [find, setFind] = useState(at.q)
  useEffect(() => {
    if (at.q !== forAddress(at.q)) set({ q: '' })
    else if (at.q !== forAddress(find)) setFind(at.q)
  }, [at.q])
  const filters: Filters = { q: find, brain: at.brain, role: at.role, state: at.state }
  const rows = ordered(found(all, filters), order)
  const filtered = Boolean(find || at.brain || at.role || at.state)
  const asked = JSON.stringify(filters)
  const [shown, setShown] = useState(PAGE)
  useEffect(() => setShown(PAGE), [asked])
  const picked = at.invite ? undefined : all.find((r) => r.id === at.who)
  // Reached by an address, whoever is picked may be far down: the list is drawn as far as them and shows them.
  const pickedAt = picked ? rows.findIndex((r) => r.id === picked.id) : -1
  useEffect(() => {
    if (pickedAt >= shown) setShown(Math.ceil((pickedAt + 1) / PAGE) * PAGE)
    else if (picked)
      document.getElementById(`open-${picked.id}`)?.closest('tr')?.scrollIntoView({ block: 'nearest' })
  }, [picked?.id, pickedAt >= shown])
  const orphans = withoutCurator(managed).filter((b) => !at.brain || b.slug === at.brain)

  const open = (id: string) => {
    setGone(null)
    setNote(null)
    set({ who: id, invite: '' }, !at.who && !at.invite)
    setLand((n) => n + 1)
  }
  const invite = (brain?: string, role?: string) => {
    setGone(null)
    setNote(null)
    // A brain being looked at is the one people are most likely invited to; what was already typed is kept.
    if (brain && !draft.emails.length)
      setDraft({ ...emptyDraft(), brains: { [brain]: role ?? 'contributor' } })
    set({ who: '', invite: '1' }, !at.who && !at.invite)
    setLand((n) => n + 1)
  }
  const close = () => {
    const back = at.who ? `open-${at.who}` : 'people-invite'
    set({ who: '', invite: '' })
    requestAnimationFrame(() => document.getElementById(back)?.focus({ preventScroll: true }))
  }
  // After «Show more», the keyboard goes to the first person just shown (the button may be gone).
  const [moreAt, setMoreAt] = useState(0)
  useEffect(() => {
    if (moreAt) document.querySelectorAll<HTMLElement>('.people-table .who-name')[moreAt]?.focus()
  }, [moreAt])
  // Up and down go from name to name; with the panel beside the list, it follows.
  const move = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const names = [...document.querySelectorAll<HTMLElement>('.people-table .who-name')]
    const i = names.indexOf(document.activeElement as HTMLElement)
    const to = names[i + (e.key === 'ArrowDown' ? 1 : -1)]
    if (i < 0 || !to) return
    e.preventDefault()
    to.focus()
    if (!picked) return
    set({ who: to.id.slice('open-'.length) })
    // Passed over, also when the panel of an invitation takes the place of a person's: the keyboard stays in the list.
    setLand(0)
  }

  return (
    <div class="people-page" data-side={picked || at.invite ? '' : undefined}>
      <div class="people-list">
        <header class="people-head">
          <div>
            <h1 class="title">{P.title}</h1>
            <p class="muted">
              {P.count(people)}
              {services ? ` · ${P.services(services)}` : ''}
              {waiting ? ` · ${P.waiting(waiting)}` : ''}
              {admin ? '' : ` · ${P.leadCurator}`}
            </p>
          </div>
          <Button
            id="people-invite"
            kind="primary"
            blocked={blocked()}
            onClick={() =>
              invite(at.brain || (managed.brains.length === 1 ? managed.brains[0]?.slug : undefined))
            }
          >
            <Icon name="plus" size={18} />
            {canInvite ? P.invite : P.addSomeone}
          </Button>
        </header>
        <div class="done">
          <p class="said ok" role="status" id="people-gone" tabIndex={-1} ref={goneAt}>
            {gone}
          </p>
          {undoing &&
          canUndo(
            undoing,
            all.find((r) => r.id === undoing.id),
          ) ? (
            <UndoButton
              by="people-gone"
              busy={undoBusy}
              onUndo={() => void bringBack(undoing)}
              onEnd={() => setUndoing(null)}
            />
          ) : null}
        </div>
        <FormAlert error={undoError} />
        {picked || at.invite ? null : (
          <>
            <Noted note={note} />
            <NotRead />
          </>
        )}
        {orphans.map((b) => (
          <p key={b.slug} class="orphan">
            <Icon name="warn" size={20} />
            <span>
              {P.orphan(b.name)}
              {at.brain === b.slug ? '' : ' '}
              {at.brain === b.slug ? null : (
                <button type="button" class="linkish" onClick={() => invite(b.slug, 'curator')}>
                  {P.orphanGo}
                </button>
              )}
            </span>
          </p>
        ))}
        {alone ? null : (
          <Toolbar at={at} set={set} rows={all} managed={managed} find={find} setFind={setFind} />
        )}
        {inv.error.value ? (
          <ErrorState error={inv.error.value} onRetry={() => void inv.reload()} focus={false} />
        ) : null}
        {rows.length === 0 ? (
          <div class="quiet-empty" data-state="filtered-empty">
            <p>{T.states.filteredEmpty}</p>
            <Button
              onClick={() => {
                setFind('')
                set({ q: '', brain: '', role: '', state: '' })
                document.getElementById('people-find')?.focus()
              }}
            >
              {T.states.clearFilters}
            </Button>
          </div>
        ) : (
          <table class="people-table" aria-label={P.tableLabel} data-admin={admin ? '' : undefined}>
            <thead>
              <tr>
                <th scope="col" class="cell-who" aria-sort={order === 'name' ? 'ascending' : undefined}>
                  <button type="button" title={P.sortName} onClick={() => setOrder('name')}>
                    {P.colPerson}
                    {order === 'name' ? <Icon name="down" size={14} /> : null}
                  </button>
                </th>
                <th scope="col" class="cell-brains">
                  {P.colBrains}
                </th>
                {admin ? (
                  <th scope="col" class="cell-rights">
                    {P.colRights}
                  </th>
                ) : null}
                <th scope="col" class="cell-seen" aria-sort={order === 'seen' ? 'descending' : undefined}>
                  <button type="button" title={P.sortSeen} onClick={() => setOrder('seen')}>
                    {admin ? P.colSeen : P.colSession}
                    {order === 'seen' ? <Icon name="down" size={14} /> : null}
                  </button>
                </th>
                <th scope="col" class="cell-state">
                  {P.colState}
                </th>
              </tr>
            </thead>
            <tbody onKeyDown={move}>
              {rows.slice(0, shown).map((r) => (
                <PersonRow
                  key={r.id}
                  row={r}
                  brain={at.brain}
                  admin={admin}
                  picked={picked?.id === r.id}
                  onOpen={() => open(r.id)}
                />
              ))}
            </tbody>
          </table>
        )}
        {rows.length > shown ? (
          <div class="actions people-more">
            <Button
              onClick={() => {
                setMoreAt(shown)
                setShown(shown + PAGE)
              }}
            >
              {P.showMore(Math.min(PAGE, rows.length - shown))}
            </Button>
            <span class="meta">{P.shownOf(shown, rows.length)}</span>
          </div>
        ) : null}
        {alone ? (
          <section class="people-alone" data-state="empty" aria-labelledby="alone-title">
            <h2 id="alone-title">{P.aloneTitle}</h2>
            <p>{P.aloneLead}</p>
            <Button blocked={blocked()} onClick={() => invite()}>
              {canInvite ? P.invite : P.addSomeone}
            </Button>
          </section>
        ) : null}
        {admin && !filtered ? <ImportedAuthors /> : null}
      </div>
      <LateNote.Provider value={note}>
        {at.invite ? (
          <InvitePanel
            managed={managed}
            canInvite={canInvite}
            draft={draft}
            setDraft={setDraft}
            made={made}
            setMade={setMade}
            links={links}
            land={land}
            late={late}
            onClose={close}
          />
        ) : picked?.invitation ? (
          <InvitedPanel
            row={picked}
            links={links}
            land={land}
            late={late}
            mayResend={canInvite}
            onClose={close}
            onGone={(text) => wentAway(picked.id, text)}
          />
        ) : picked ? (
          <PersonPanel
            row={picked}
            managed={managed}
            links={links}
            land={land}
            late={late}
            onClose={close}
            onGone={(text, back) => wentAway(picked.id, text, back)}
          />
        ) : null}
      </LateNote.Provider>
    </div>
  )
}

function Loaded({ who }: { who: Me }) {
  const r = peopleResource()
  useFresh(r)
  // No longer theirs to see: what was read before goes too, and it is said.
  const refused = r.error.value?.status === 403
  useEffect(() => {
    if (refused) forget('people:')
  }, [refused])
  if (refused) return <Refused />
  if (r.data.value) return <Manager who={who} managed={r.data.value} />
  return (
    <>
      <div class="title-row">
        <h1 class="title">{P.title}</h1>
      </div>
      {r.error.value ? (
        <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
      ) : (
        <Skeleton rows={6} />
      )}
    </>
  )
}

function Refused() {
  // «You removed your own administrator rights» is said once, then it reads as any other refusal.
  const [left, setLeft] = useState(false)
  useEffect(() => {
    if (takeLeftAdmin()) setLeft(true)
  }, [])
  return (
    <>
      <div class="title-row">
        <h1 class="title">{P.title}</h1>
      </div>
      <div class="state forbidden" role="alert" data-state="forbidden">
        <span class="kind">{T.kind.noAccess}</span>
        <h2>{T.states.forbiddenTitle}</h2>
        <p>{left ? T.admin.leftAdmin : P.cannot}</p>
        <p class="how">{left ? T.admin.leftAdminHow : P.cannotHow}</p>
        <p>
          <a href="/">{T.states.goHome}</a>
        </p>
      </div>
    </>
  )
}

export function People() {
  const who = me().data.value
  const mine = brainsResource()
  if (!who) return <Skeleton rows={3} />
  if (!who.account.isAdmin && !mine.data.value && !mine.error.value) return <Skeleton rows={3} />
  if (!managesPeople(who, mine.data.value?.brains)) return <Refused />
  return <Loaded who={who} />
}
