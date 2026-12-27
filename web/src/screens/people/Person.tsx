// One person (or service account) in the panel: what they reach and with which role, what their agents reach, their
// rights and, at the end, what cuts them off. Each change is saved as it is made and said in words; what cannot be
// changed says why. A curator sees and changes only the brains they curate; rights and access are the administration's.
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { ago, clientLabel } from '../../lib/brains.ts'
import { rightsChanged } from '../../lib/flags.ts'
import {
  isNobodys,
  type Managed,
  type Recovery,
  ROLES,
  type Role,
  type Row,
  rowsOf,
  whyNot,
} from '../../lib/people.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { CopyButton } from '../../ui/CopyButton.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { Icon } from '../../ui/icons.tsx'
import { ErrorState, FormAlert, Skeleton } from '../../ui/states.tsx'
import { blocked, Said, useSaid } from '../admin/parts.tsx'
import { OwnName } from '../OwnName.tsx'
import { DeactivateDialog } from './Deactivate.tsx'
import { agentsResource, changed, invitationsResource, peopleResource } from './data.ts'
import { type Late, type Saving, useHere, useSaving } from './late.tsx'
import { LinkBox, type Links } from './links.tsx'
import { Avatar, BrainChip, BrainPicker, type Chosen, RolePicker, StateMark } from './parts.tsx'
import { Side } from './Side.tsx'
import { ToCheck } from './ToCheck.tsx'
import { canUndo, type Undo, UndoButton, undo, undoneText } from './Undo.tsx'

const P = T.people
const S = T.settings
const A = T.admin

export function PanelPart({
  title,
  lead,
  children,
}: {
  title: string
  lead?: string | null
  children: ComponentChildren
}) {
  return (
    <section class="side-part" aria-label={title}>
      <h3>{title}</h3>
      {lead ? <p class="meta">{lead}</p> : null}
      {children}
    </section>
  )
}

export function WhoHead({ row, children }: { row: Row; children?: ComponentChildren }) {
  // Only one's own: nobody changes the name of another person.
  const [editing, setEditing] = useState(false)
  const [back, setBack] = useState<'side-title' | 'edit-own-name' | null>(null)
  useEffect(() => {
    if (!back) return
    document.getElementById(back)?.focus()
    setBack(null)
  }, [back])
  const shut = (to: 'side-title' | 'edit-own-name') => {
    setEditing(false)
    setBack(to)
  }
  return (
    <div class="who-head">
      <Avatar row={row} large />
      <div>
        <h2 id="side-title" tabIndex={-1} data-land>
          {row.name}
        </h2>
        <p class="who-marks">
          <StateMark row={row} />
          {row.you ? <span class="tag">{P.you}</span> : null}
          {row.kind === 'service' ? <span class="tag">{P.service}</span> : null}
          {children}
          {row.you && !editing ? (
            <button
              type="button"
              id="edit-own-name"
              class="button quiet edit-name"
              onClick={() => setEditing(true)}
            >
              <Icon name="pencil" size={16} />
              {T.profile.editName}
            </button>
          ) : null}
        </p>
        {editing ? (
          <OwnName
            name={row.name}
            land
            onSaved={() => shut('side-title')}
            onCancel={() => shut('edit-own-name')}
          />
        ) : null}
      </div>
    </div>
  )
}

// A right that is on or off. Off to the hand but reachable when it cannot change: the reason is read with it.
function Switch({
  id,
  label,
  hint,
  on,
  why,
  busy,
  onTurn,
}: {
  id: string
  label: string
  hint: string
  on: boolean
  why?: string | null
  busy: boolean
  onTurn: () => void
}) {
  return (
    <div class="switch-row">
      <div>
        <p id={`${id}-label`} class="switch-label">
          {label}
        </p>
        <p id={`${id}-hint`} class="meta">
          {why ?? hint}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        class="right-switch"
        aria-checked={on ? 'true' : 'false'}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        aria-disabled={why || busy ? 'true' : undefined}
        onClick={() => {
          if (!why && !busy) onTurn()
        }}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  )
}

// How many invitations went with a change of role or a removal, as the server answers it.
const withdrawnBy = (out: unknown): number => {
  type N = { invitationsWithdrawn?: number }
  const o = out as (N & { member?: N; account?: N }) | undefined
  return o?.invitationsWithdrawn ?? o?.member?.invitationsWithdrawn ?? o?.account?.invitationsWithdrawn ?? 0
}

type Act = (
  key: string,
  run: () => Promise<unknown>,
  // What is said of it, from the answer when only that knows.
  done: string | ((out: unknown) => string),
  o?: { focus?: boolean; undo?: Undo | undefined },
) => Promise<boolean>

// Asked where it is, as in the profile: the question takes the keyboard, and keeping it gives it back.
function RevokeAgent({
  id,
  name,
  busy,
  onRevoke,
}: {
  id: string
  name: string
  busy: boolean
  onRevoke: () => void
}) {
  const [asking, setAsking] = useState(false)
  const back = useRef(false)
  useEffect(() => {
    if (asking) document.getElementById(`revoke-${id}-yes`)?.focus()
    else if (back.current) document.getElementById(`revoke-${id}`)?.focus()
    back.current = false
  }, [asking])
  if (!asking)
    return (
      <div class="agent-out">
        <Button
          id={`revoke-${id}`}
          blocked={blocked()}
          aria-label={T.profile.revokeNamed(name)}
          onClick={() => setAsking(true)}
        >
          {T.profile.revoke}
        </Button>
      </div>
    )
  return (
    <div class="confirm">
      <p>{T.profile.revokeLead}</p>
      <div class="actions">
        <Button
          id={`revoke-${id}-yes`}
          kind="primary"
          pending={busy}
          pendingLabel={T.states.pending}
          blocked={blocked()}
          onClick={onRevoke}
        >
          {T.profile.revokeNamed(name)}
        </Button>
        <Button
          kind="quiet"
          onClick={() => {
            back.current = true
            setAsking(false)
          }}
        >
          {T.profile.keep}
        </Button>
      </div>
    </div>
  )
}

function Agents({
  row,
  brains,
  saving,
  act,
}: {
  row: Row
  brains: Managed['brains']
  saving: Saving
  act: Act
}) {
  const r = agentsResource(row.id)
  useFresh(r)
  const d = r.data.value
  const service = row.kind === 'service'
  const nameOf = (slug: string) => brains.find((b) => b.slug === slug)?.name ?? slug
  const inside = new Set(row.brains.map((b) => b.slug))
  // A key named for a brain its person has left reaches it no more.
  const where = (all: boolean, slugs: readonly string[]) => {
    if (all) return P.inAll
    const now = slugs.filter((s) => inside.has(s))
    return now.length ? P.inSome(now.map(nameOf).join(', ')) : P.inNone
  }
  const items = d
    ? [
        ...d.keys.map((k) => ({
          id: k.id,
          revoke: 'revokeKey' as const,
          name: k.name,
          mark: `…${k.last4}`,
          what: `${k.perm === 'read' ? P.canRead : P.canWrite} ${where(k.allBrains !== false, k.brains ?? [])}`,
          with: k.liveShortKeys ? P.liveShort(k.liveShortKeys) : clientLabel(k.lastClient),
          at: k.lastUsedAt,
        })),
        ...d.apps.map((a) => ({
          id: a.id,
          revoke: 'revokeAccountApp' as const,
          name: a.name,
          mark: null,
          what: `${a.perm === 'read' ? P.canRead : P.canWrite} ${where(a.allBrains, a.brains)}`,
          with: null,
          at: a.lastRequestAt,
        })),
      ]
    : null
  return (
    <PanelPart title={service ? P.agentsService : P.agents} lead={service ? null : P.agentsLead}>
      {!items ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
        ) : (
          <Skeleton rows={2} />
        )
      ) : items.length === 0 ? (
        <p class="muted">{service ? P.noKeys : P.noAgents}</p>
      ) : (
        <ul class="agents">
          {items.map((x) => (
            <li key={x.id}>
              <Icon name={service ? 'key' : 'connect'} size={18} />
              <div>
                <p class="agent-name">
                  {x.name} {x.mark ? <span class="mono meta">{x.mark}</span> : null}
                </p>
                <p class="meta">
                  {x.what}
                  {x.with ? ` · ${x.with}` : ''}
                </p>
              </div>
              <p class="meta agent-used">{x.at ? P.usedAt(ago(x.at) ?? '') : P.neverUsed}</p>
              {service ? null : (
                <RevokeAgent
                  id={x.id}
                  name={x.name}
                  busy={saving.has(`agent:${x.id}`)}
                  onRevoke={() =>
                    void act(
                      `agent:${x.id}`,
                      async () => {
                        await api.call(x.revoke, { path: { id: x.id } })
                        await r.reload()
                      },
                      T.profile.revoked(x.name),
                      { focus: true },
                    )
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {service ? (
        <p>
          <a href="/admin/services">{P.keysLink}</a>
        </p>
      ) : null}
    </PanelPart>
  )
}

type Asking =
  | { what: 'leave'; slug: string; name: string }
  | { what: 'demote'; slug: string; name: string; role: string }
  | { what: 'raise'; slug: string; name: string; role: string }
  | { what: 'admin'; to: boolean }
  | { what: 'confirm-email' }
  | { what: 'free-email' }
  | { what: 'deactivate' }

export function PersonPanel({
  row,
  managed,
  links,
  land,
  late,
  onClose,
  onGone,
}: {
  row: Row
  managed: Managed
  links: Links
  land: number
  late: Late
  onClose: () => void
  // They are in none of the brains I manage now: the list says what was done, since this panel goes with them.
  onGone: (text: string, undo: Undo | null) => void
}) {
  const said = useSaid()
  const saving = useSaving(row.id)
  const here = useHere(row.id)
  // What is saved at once is said at once: as many texts, and as many refusals, as things there were.
  const batch = useRef<{ n: number; said: string[] }>({ n: 0, said: [] })
  const [errors, setErrors] = useState<ApiError[]>([])
  const [asking, setAsking] = useState<Asking | null>(null)
  const [adding, setAdding] = useState<Chosen | null>(null)
  const [undoing, setUndoing] = useState<Undo | null>(null)
  // Another person: nothing said or half done about the one before stays. As it is drawn: a moment after, it would take
  // away what a quick person has started with this one.
  useLayoutEffect(() => {
    batch.current = { n: 0, said: [] }
    said.say(null)
    setErrors([])
    setAsking(null)
    setAdding(null)
    setUndoing(null)
  }, [row.id])
  const admin = managed.scope === 'installation'
  const service = row.kind === 'service'
  const active = row.state === 'active'
  const others = active ? managed.brains.filter((b) => !row.brains.some((x) => x.slug === b.slug)) : []
  const left = Object.fromEntries(
    Object.entries(adding ?? {}).filter(([slug]) => others.some((b) => b.slug === slug)),
  )
  const reason = (slug: string) => (role: string) => {
    const why = whyNot(row, slug, role)
    return why === null ? null : why === 'only-curator' ? P.why.onlyCurator : P.why.service
  }

  // Nothing said about what came before stays, unless something is still being saved: then it is all said together.
  const begin = (key: string) => {
    if (!saving.any()) {
      batch.current = { n: 0, said: [] }
      setErrors([])
      said.say(null)
      setUndoing(null)
    }
    batch.current.n += 1
    saving.start(key)
  }
  const failed = (e: unknown) =>
    here(row.id) ? setErrors((all) => [...all, e as ApiError]) : late.fail(row.name, e as ApiError)
  // `focus`: the control pressed is gone afterwards, so the keyboard goes to what was done.
  const act: Act = async (key, run, words, o = {}) => {
    // Its control says it is being saved, and does not send it again.
    if (saving.has(key)) return false
    begin(key)
    try {
      const out = await run()
      const gone = withdrawnBy(out)
      let done = typeof words === 'function' ? words(out) : words
      if (gone) done = `${done} ${P.invitesGone(gone)}`
      await changed(row.you)
      if (peopleResource().data.value?.people.every((p) => p.id !== row.id)) {
        onGone(done, row.you ? null : (o.undo ?? null))
        return true
      }
      if (!here(row.id)) {
        late.say(done, row.you ? null : (o.undo ?? null))
        return true
      }
      const { n, said: before } = batch.current
      batch.current.said = [...before, done]
      // The keyboard is not taken from whatever else they are at meanwhile.
      said.say(
        batch.current.said.join(' '),
        o.focus === true && (n === 1 || document.activeElement === document.body),
      )
      setUndoing(n === 1 ? (o.undo ?? null) : null)
      return true
    } catch (e) {
      failed(e)
      // Someone else may have changed it meanwhile: what is on screen is what there is.
      await changed(false)
      return false
    } finally {
      saving.end(key)
    }
  }
  const undoOf = (slug: string, now: string | null): Undo | undefined => {
    const b = row.brains.find((x) => x.slug === slug)
    return b && { id: row.id, who: row.name, slug, brain: b.name, was: b.role, now }
  }
  const setRole = (slug: string, name: string, role: string) =>
    act(
      `role:${slug}`,
      // With the role on screen: if someone changed it meanwhile, nothing is done and it is said.
      () =>
        api.call('setMemberRole', {
          path: { slug, account: row.id },
          body: { role, was: row.brains.find((b) => b.slug === slug)?.role },
        }),
      P.nowRoleIn(row.name, role, name),
      { undo: undoOf(slug, role) },
    )
  const pick = (slug: string, name: string, role: string) => {
    const now = row.brains.find((b) => b.slug === slug)?.role
    if (row.you && now === 'curator') setAsking({ what: 'demote', slug, name, role })
    else if (row.you && ROLES.indexOf(role as Role) > ROLES.indexOf(now as Role))
      setAsking({ what: 'raise', slug, name, role })
    else void setRole(slug, name, role)
  }
  const patch = async (body: Record<string, boolean>, done: string) => {
    const ok = await act(
      `right:${Object.keys(body)[0]}`,
      () => api.call('updateAccount', { path: { id: row.id }, body }),
      done,
    )
    rightsChanged({ ok, self: row.you, body })
  }
  const add = async () => {
    // Those already done when an earlier try stopped half way are not sent again.
    const chosen = Object.entries(left)
    if (!chosen.length) return
    const names = chosen.map(([slug]) => managed.brains.find((b) => b.slug === slug)?.name ?? slug)
    const ok = await act(
      'add',
      async () => {
        for (const [slug, role] of chosen)
          await api.call('addMember', { path: { slug }, body: { account: row.id, role } })
      },
      P.addedTo(row.name, names.join(', ')),
      { focus: true },
    )
    if (ok && here(row.id)) setAdding(null)
  }
  const reset = async () => {
    begin('reset')
    try {
      const out = await api.call<{ link: string; recovery?: Recovery }>('resetLink', { path: { id: row.id } })
      const r = out.recovery
      // With no address saved, the link is only its last part.
      const address = out.link.slice(0, out.link.indexOf('/reset#'))
      links.put([
        {
          of: row.id,
          title: P.resetFor(row.name),
          who: row.email ?? row.name,
          link: out.link,
          note: P.linkHour,
          at: address ? P.linkAt(address) : P.linkNoAddress,
          does: r
            ? [
                (!r.emailBack ? P.linkSame : isNobodys(r.email) ? P.linkNobodys : P.linkBack)(
                  row.name,
                  r.email,
                ),
                P.linkEnds,
                ...(r.secondFactorOff ? [P.linkFactor] : []),
                ...(row.rights?.isAdmin ? [P.linkLeft] : []),
              ]
            : [],
        },
      ])
      if (!here(row.id)) return late.say(P.linkMade(row.name))
      batch.current.said.push(P.linkMade(row.name))
      said.say(batch.current.said.join(' '))
      requestAnimationFrame(() => document.getElementById(`copy-${row.id}`)?.focus())
    } catch (e) {
      failed(e)
    } finally {
      saving.end('reset')
    }
  }
  const seen = ago(row.lastSeenAt)
  const link = links.of(row.id)
  const off = blocked()
  return (
    <Side title={row.name} land={land} onClose={onClose} head={<WhoHead key={row.id} row={row} />}>
      <div class="who-facts">
        {row.email ? (
          <p class="who-email">
            <span>{row.email}</span>
            <CopyButton text={row.email} label={P.copyEmail} />
          </p>
        ) : null}
        {row.unconfirmed || row.toConfirm ? (
          <div class="unconfirmed">
            <p>
              <span class="tag">{isNobodys(row.email) ? P.noEmail : P.unconfirmed}</span>
            </p>
            <p>
              {(isNobodys(row.email) ? P.noEmailLead : row.toConfirm ? P.toConfirmLead : P.unconfirmedLead)(
                row.name,
              )}
            </p>
            {isNobodys(row.email) ? null : admin && !row.you ? (
              <div class="actions">
                <Button
                  blocked={off}
                  pending={saving.has('email')}
                  onClick={() => setAsking({ what: 'confirm-email' })}
                >
                  {P.confirmEmail}
                </Button>
                {row.toConfirm ? null : (
                  <Button kind="quiet" blocked={off} onClick={() => setAsking({ what: 'free-email' })}>
                    {P.freeEmail}
                  </Button>
                )}
              </div>
            ) : (
              <p class="meta">{admin ? P.toConfirmAsk : P.unconfirmedAsk}</p>
            )}
          </div>
        ) : null}
        {active && !row.rights?.isAdmin
          ? row.takenOff.map((e) => (
              <div key={e} class="unconfirmed">
                <p>{P.takenOffLead(e, row.name)}</p>
                <div class="actions">
                  <Button
                    blocked={off}
                    pending={saving.has(`allow:${e}`)}
                    aria-label={`${P.allowEmail}: ${e}`}
                    onClick={() =>
                      void act(
                        `allow:${e}`,
                        () => api.call('allowPersonEmail', { path: { id: row.id }, body: { email: e } }),
                        P.emailAllowed(row.name, e),
                        { focus: true },
                      )
                    }
                  >
                    {P.allowEmail}
                  </Button>
                </div>
              </div>
            ))
          : null}
        <p class="meta">
          {admin
            ? seen
              ? (service ? P.lastUsed : P.seenAt)(seen)
              : service
                ? P.neverUsed
                : P.neverSeen
            : seen
              ? P.sessionAt(seen)
              : P.neverSession}
        </p>
      </div>
      <div class="done">
        <Said text={said.said} id="people-said" focus={said.focus} />
        {undoing && said.said && canUndo(undoing, row) ? (
          <UndoButton
            key={`${undoing.slug}:${undoing.now}`}
            by="people-said"
            busy={saving.has(`role:${undoing.slug}`)}
            onUndo={() =>
              void act(`role:${undoing.slug}`, () => undo(undoing), undoneText(undoing), { focus: true })
            }
            onEnd={() => setUndoing(null)}
          />
        ) : null}
      </div>
      {errors.map((e) => (
        <FormAlert key={e} error={e} />
      ))}

      <PanelPart
        title={service ? P.reachesService : P.reaches}
        lead={active ? (service ? P.reachesServiceNote : P.reachesNote) : P.goneNote}
      >
        {row.brains.length === 0 ? (
          <p class="muted">{active ? P.reachesNothing : P.reachesNothingGone}</p>
        ) : (
          <ul class="reach-list">
            {row.brains.map((b) => (
              <li key={b.slug}>
                <p class="reach-name">{b.name}</p>
                {active ? (
                  <RolePicker
                    label={P.roleOfIn(row.name, b.name)}
                    value={b.role}
                    why={off ? () => off : reason(b.slug)}
                    busy={saving.has(`role:${b.slug}`)}
                    onPick={(role) => pick(b.slug, b.name, role)}
                  />
                ) : (
                  <p class="meta">{P.roleNames[b.role]}</p>
                )}
                {b.only ? null : (
                  <button
                    type="button"
                    class="button quiet reach-out"
                    aria-label={row.you ? S.leave(b.name) : S.removeFrom(row.name, b.name)}
                    title={row.you ? S.leaveShort : S.removeShort}
                    aria-disabled={off || saving.has(`role:${b.slug}`) ? 'true' : undefined}
                    onClick={() => {
                      if (!off && !saving.has(`role:${b.slug}`))
                        setAsking({ what: 'leave', slug: b.slug, name: b.name })
                    }}
                  >
                    <Icon name="close" size={18} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {others.length === 0 ? null : adding === null ? (
          <div>
            <Button blocked={off} onClick={() => setAdding({})}>
              <Icon name="plus" size={18} />
              {P.addToBrain}
            </Button>
          </div>
        ) : (
          <div class="adding">
            <BrainPicker brains={others} chosen={left} onChange={setAdding} service={service} />
            {row.you ? <p class="meta">{P.curatorsTold}</p> : null}
            <div class="actions">
              <Button
                kind="primary"
                pending={saving.has('add')}
                pendingLabel={S.adding}
                blocked={Object.keys(left).length ? off : P.need.brain}
                onClick={() => void add()}
              >
                {P.addNow(Object.keys(left).length)}
              </Button>
              <Button kind="quiet" onClick={() => setAdding(null)}>
                {P.cancel}
              </Button>
            </div>
          </div>
        )}
      </PanelPart>

      {admin && active ? (
        <Agents key={row.id} row={row} brains={managed.brains} saving={saving} act={act} />
      ) : null}

      {row.rights && !service && active ? (
        <PanelPart title={P.rights}>
          <Switch
            id="right-admin"
            label={P.isAdmin}
            hint={P.isAdminHint}
            on={row.rights.isAdmin}
            why={row.lastAdmin ? A.onlyAdminWhy : off}
            busy={saving.has('right:isAdmin')}
            onTurn={() => setAsking({ what: 'admin', to: !row.rights?.isAdmin })}
          />
          <Switch
            id="right-create"
            label={P.canCreate}
            hint={P.canCreateHint}
            on={row.rights.canCreateBrains}
            why={row.rights.isAdmin ? P.adminCreates : off}
            busy={saving.has('right:canCreateBrains')}
            onTurn={() => {
              const to = !row.rights?.canCreateBrains
              void patch({ canCreateBrains: to }, to ? A.canCreateNow(row.name) : A.cannotCreateNow(row.name))
            }}
          />
        </PanelPart>
      ) : null}

      {admin ? (
        <PanelPart title={P.access}>
          {row.you ? (
            <p class="muted">
              {P.ownAccess} <a href="/profile/security">{P.ownProfile}</a>
            </p>
          ) : active ? (
            <>
              {service ? null : (
                <div class="access-row">
                  <p class="meta">{P.passwordHint}</p>
                  <Button pending={saving.has('reset')} blocked={off} onClick={() => void reset()}>
                    {P.passwordLink}
                  </Button>
                </div>
              )}
              {link ? <LinkBox x={link} onDone={() => links.drop(row.id)} /> : null}
              <div class="access-row">
                <p class="meta">{service ? P.deactivateServiceHint : P.deactivateHint}</p>
                <Button
                  blocked={row.lastAdmin ? A.onlyAdminWhy : off}
                  aria-label={A.deactivate(row.name)}
                  onClick={() => setAsking({ what: 'deactivate' })}
                >
                  {A.deactivateShort}
                </Button>
              </div>
            </>
          ) : (
            <div class="access-row">
              <p class="meta">{P.reactivateHint}</p>
              <Button
                pending={saving.has('restore')}
                pendingLabel={T.states.pending}
                blocked={off}
                aria-label={A.reactivate(row.name)}
                onClick={() =>
                  void act(
                    'restore',
                    () => api.call('restoreAccount', { path: { id: row.id } }),
                    A.reactivated(row.name),
                    { focus: true },
                  )
                }
              >
                {A.reactivateShort}
              </Button>
            </div>
          )}
        </PanelPart>
      ) : null}

      <Ask
        row={row}
        waiting={
          rowsOf(managed, invitationsResource().data.value ?? [], '').find(
            (r) => r.state === 'invited' && r.email?.toLowerCase() === row.email?.toLowerCase(),
          ) ?? null
        }
        asking={asking}
        onClose={() => setAsking(null)}
        setRole={setRole}
        patch={patch}
        act={act}
        undoOf={undoOf}
      />
      <DeactivateDialog
        a={asking?.what === 'deactivate' ? row : null}
        onClose={() => setAsking(null)}
        onLate={failed}
        onDone={async (out) => {
          if (here(row.id)) setAsking(null)
          links.drop(row.id)
          await changed(false)
          const slugs = out.brainsWithoutCurator
          const done = [
            A.deactivated_(row.name),
            slugs.length ? A.orphans(slugs) : '',
            out.invitationsWithdrawn ? P.invitesGone(out.invitationsWithdrawn) : '',
          ]
            .filter(Boolean)
            .join(' ')
          if (!here(row.id)) return late.say(done)
          setUndoing(null)
          said.say(done, true)
        }}
      />
    </Side>
  )
}

// What is asked before it is done: leaving a brain, giving up one's own role, the administrator's rights.
function Ask({
  row,
  waiting,
  asking,
  onClose,
  setRole,
  patch,
  act,
  undoOf,
}: {
  row: Row
  // The invitation that waits for their email.
  waiting: Row | null
  asking: Asking | null
  onClose: () => void
  setRole: (slug: string, name: string, role: string) => Promise<boolean>
  patch: (body: Record<string, boolean>, done: string) => Promise<void>
  act: Act
  undoOf: (slug: string, now: string | null) => Undo | undefined
}) {
  const what = asking && asking.what !== 'deactivate' ? asking : null
  const email = row.email ?? ''
  const texts = !what
    ? { title: '', lead: '', go: '' }
    : what.what === 'leave'
      ? row.you
        ? { title: S.leave(what.name), lead: S.removeSelfLead(what.name), go: S.leaveNow(what.name) }
        : {
            title: S.removeFrom(row.name, what.name),
            lead: S.removeLead(row.name, what.name),
            go: S.removeFrom(row.name, what.name),
          }
      : what.what === 'confirm-email'
        ? {
            title: P.confirmEmailTitle(email),
            lead: (row.toConfirm ? P.confirmAdminLead : P.confirmEmailLead)(row.name),
            go: P.confirmEmailGo,
          }
        : what.what === 'free-email'
          ? { title: P.freeEmailTitle(email), lead: P.freeEmailLead(row.name), go: P.freeEmail }
          : what.what === 'raise'
            ? {
                title: P.raiseSelfTitle(P.roles[what.role] ?? what.role, what.name),
                lead: P.curatorsTold,
                go: P.raiseSelfGo(P.roles[what.role] ?? what.role),
              }
            : what.what === 'demote'
              ? {
                  title: S.demoteSelfTitle,
                  lead: S.demoteSelfLead(what.name, what.role),
                  go: S.demoteSelfConfirm,
                }
              : what.to
                ? { title: A.makeAdminTitle(row.name), lead: A.makeAdminLead(row.name), go: A.makeAdminShort }
                : row.you
                  ? { title: A.unAdminSelfTitle, lead: A.unAdminSelfLead, go: A.unAdminSelf }
                  : { title: A.unAdminTitle(row.name), lead: A.unAdminLead(row.name), go: A.unAdminShort }
  // An administrator invites without curating: theirs stay.
  const endsCurating =
    !row.rights?.isAdmin &&
    (what?.what === 'demote' ||
      (what?.what === 'leave' && row.brains.some((b) => b.slug === what.slug && b.role === 'curator')))
  const go = () => {
    onClose()
    if (!what) return
    if (what.what === 'leave')
      void act(
        `role:${what.slug}`,
        () => api.call('removeMember', { path: { slug: what.slug, account: row.id } }),
        S.removed(row.name, what.name),
        { focus: true, undo: undoOf(what.slug, null) },
      )
    else if (what.what === 'confirm-email')
      void act(
        'email',
        () => api.call('confirmPersonEmail', { path: { id: row.id }, body: { email } }),
        P.emailConfirmed(email, row.name),
        { focus: true },
      )
    else if (what.what === 'free-email')
      void act(
        'email',
        () => api.call('freePersonEmail', { path: { id: row.id }, body: { email } }),
        (out) => {
          const { account } = out as { account: { email: string; emailConfirmed: boolean } }
          return (account.emailConfirmed ? P.emailFreed : P.emailFreedNone)(row.name, account.email)
        },
        { focus: true },
      )
    else if (what.what === 'demote' || what.what === 'raise') void setRole(what.slug, what.name, what.role)
    else void patch({ isAdmin: what.to }, what.to ? A.nowAdmin(row.name) : A.noLongerAdmin(row.name))
  }
  return (
    <Dialog open={what !== null} title={texts.title} onClose={onClose}>
      <p>{texts.lead}</p>
      {what?.what === 'confirm-email' && waiting?.invitation ? (
        <>
          <p>{P.openInvite(email)}</p>
          {waiting.brains.length ? (
            <p class="chips-line">
              {waiting.brains.map((b) => (
                <BrainChip key={b.slug} b={b} />
              ))}
            </p>
          ) : null}
          {waiting.invitation.isAdmin ? (
            <p>{P.joinsAdmin}</p>
          ) : waiting.invitation.canCreateBrains ? (
            <p>{P.joinsCreates}</p>
          ) : null}
          <p>{P.openInviteStop(row.name)}</p>
        </>
      ) : null}
      {what?.what === 'admin' && !what.to ? <p>{row.you ? P.invitesLessSelf : P.invitesLess}</p> : null}
      {what?.what === 'admin' && !what.to && !row.you ? <ToCheck id={row.id} /> : null}
      {endsCurating ? <p>{row.you ? P.invitesGoSelf : P.invitesGoHere}</p> : null}
      <div class="actions">
        <Button
          kind={
            what?.what === 'raise' || what?.what === 'confirm-email' || (what?.what === 'admin' && what.to)
              ? 'primary'
              : 'danger'
          }
          blocked={blocked()}
          onClick={go}
        >
          {texts.go}
        </Button>
        <Button kind="quiet" onClick={onClose}>
          {P.cancel}
        </Button>
      </div>
    </Dialog>
  )
}
