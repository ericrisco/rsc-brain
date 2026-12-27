// Members, a section of the brain (spec B4 «Roles y miembros»; out of the settings since spec
// rsc-brain-members-and-days). Who: everyone in the brain reads who is here and with which role; its curators add,
// change a role, remove and leave. Done when: the list says what changed, in words. Risks: a brain left without a
// curator (refused by the server, and said on the row before anyone tries); giving up one's own role by mistake (asked
// first). Who may do what, and who sees the emails, is the server's; this screen only offers it to whoever may. An
// archived brain still changes who is in it.
import { useEffect, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import type { ApiError } from '../api/client.ts'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { invalidate, resource } from '../api/resource.ts'
import { useOnChange } from '../lib/follow.ts'
import { isNobodys } from '../lib/people.ts'
import { type Member, type MemberRow, memberNamed, memberRows, ROLES } from '../lib/settings.ts'
import { me, online } from '../session.ts'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Dialog } from '../ui/Dialog.tsx'
import { Field } from '../ui/Field.tsx'
import { ErrorState, FormAlert, Skeleton } from '../ui/states.tsx'
import { blocked, Part, Said, useSaid } from './admin/parts.tsx'
import { brainResource } from './Brain.tsx'

const S = T.settings

type BrainInfo = { slug: string; name: string }

// The members with their emails (curators see them); the journal reads the same list for names.
const membersResource = (slug: string) =>
  resource<{ members: Member[] }>(`brain:${slug}:members`, () =>
    api.call<{ members: Member[] }>('members', { path: { slug } }),
  )

function MemberItem({
  m,
  brain,
  onSaved,
  onFailed,
  failed,
}: {
  m: MemberRow
  brain: BrainInfo
  onSaved: (text: string, you: boolean) => Promise<void>
  onFailed: (id: string, e: ApiError | null) => void
  failed: ApiError | null
}) {
  const [pick, setPick] = useState(m.role)
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [selfDemote, setSelfDemote] = useState(false)
  const { route } = useLocation()
  // The choice follows the saved role when that role changes (a save, another curator's change read again).
  useOnChange(m.role, () => setPick(m.role))
  useEffect(() => {
    if (asking) document.getElementById(`remove-yes-${m.accountId}`)?.focus()
  }, [asking])
  const reasonId = `only-curator-${m.accountId}`
  const save = async () => {
    setBusy(true)
    onFailed(m.accountId, null)
    try {
      await api.call('setMemberRole', {
        path: { slug: brain.slug, account: m.accountId },
        body: { role: pick, was: m.role },
      })
      await onSaved(S.nowRole(m.name, pick), m.you)
    } catch (e) {
      onFailed(m.accountId, e as ApiError)
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setBusy(true)
    onFailed(m.accountId, null)
    try {
      await api.call('removeMember', { path: { slug: brain.slug, account: m.accountId } })
      setAsking(false)
      if (m.you) {
        invalidate('brains')
        route('/', true)
        return
      }
      await onSaved(S.removed(m.name, brain.name), false)
    } catch (e) {
      onFailed(m.accountId, e as ApiError)
    } finally {
      setBusy(false)
    }
  }
  const changed = pick !== m.role
  return (
    <li class="with-actions" data-member={m.accountId}>
      <div>
        <p class="list-title">
          {m.name}
          {m.you ? <span class="tag">{S.you}</span> : null}
          {m.kind === 'service' ? <span class="tag">{S.service}</span> : null}
          {m.lastCurator ? <span class="tag ok">{S.onlyCurator}</span> : null}
        </p>
        {m.email ? <p class="meta mono wrap">{m.email}</p> : null}
        {m.emailConfirmed === false ? (
          <p>
            <span class="tag">{isNobodys(m.email) ? T.people.noEmail : T.people.unconfirmed}</span>
          </p>
        ) : null}
        {m.lastCurator ? (
          <p class="meta" id={reasonId}>
            {S.onlyCuratorWhy}
          </p>
        ) : null}
        {failed ? (
          <p class="problem" role="alert">
            {failed.message} {failed.howToProceed}
          </p>
        ) : null}
      </div>
      <div class="actions member-actions">
        <select
          id={`role-${m.accountId}`}
          aria-label={S.roleOf(m.name)}
          aria-describedby={m.lastCurator ? reasonId : undefined}
          value={pick}
          aria-disabled={m.lastCurator ? 'true' : undefined}
          onChange={(e) => {
            // Off but reachable (its reason is read with it): a change there goes back at once.
            if (m.lastCurator) {
              e.currentTarget.value = m.role
              return
            }
            setPick(e.currentTarget.value)
          }}
        >
          {m.roles.map((x) => (
            <option key={x} value={x}>
              {T.people.roles[x]}
            </option>
          ))}
        </select>
        {changed ? (
          <Button
            kind="primary"
            pending={busy}
            pendingLabel={S.saving}
            blocked={blocked()}
            aria-label={S.saveRoleOf(m.name)}
            onClick={() => {
              if (m.you && m.role === 'curator' && pick !== 'curator') setSelfDemote(true)
              else void save()
            }}
          >
            {S.saveRole}
          </Button>
        ) : null}
        {m.lastCurator || asking || changed ? null : (
          <Button
            blocked={blocked()}
            aria-label={m.you ? S.leave(brain.name) : S.remove(m.name)}
            onClick={() => setAsking(true)}
          >
            {m.you ? S.leaveShort : S.removeShort}
          </Button>
        )}
      </div>
      {asking ? (
        <div class="confirm">
          <p>{m.you ? S.removeSelfLead(brain.name) : S.removeLead(m.name, brain.name)}</p>
          <div class="actions">
            <Button
              id={`remove-yes-${m.accountId}`}
              kind="primary"
              pending={busy}
              pendingLabel={T.states.pending}
              blocked={blocked()}
              onClick={() => void remove()}
            >
              {m.you ? S.leaveNow(brain.name) : S.removeFrom(m.name, brain.name)}
            </Button>
            <Button
              kind="quiet"
              onClick={() => {
                setAsking(false)
                document.getElementById(`role-${m.accountId}`)?.focus()
              }}
            >
              {S.keep}
            </Button>
          </div>
        </div>
      ) : null}
      <Dialog open={selfDemote} title={S.demoteSelfTitle} onClose={() => setSelfDemote(false)}>
        <p>{S.demoteSelfLead(brain.name, pick)}</p>
        <div class="actions">
          <Button
            kind="danger"
            onClick={() => {
              setSelfDemote(false)
              void save()
            }}
          >
            {S.demoteSelfConfirm}
          </Button>
          <Button kind="quiet" onClick={() => setSelfDemote(false)}>
            {S.keep}
          </Button>
        </div>
      </Dialog>
    </li>
  )
}

// Someone in the brain, for whoever only reads who is here.
function MemberLine({ m }: { m: MemberRow }) {
  return (
    <li class="with-actions" data-member={m.accountId}>
      <p class="list-title">
        {m.name}
        {m.you ? <span class="tag">{S.you}</span> : null}
        {m.kind === 'service' ? <span class="tag">{S.service}</span> : null}
      </p>
      <p class="muted">{T.people.roles[m.role] ?? m.role}</p>
    </li>
  )
}

// The list and, for a curator, the form that adds to it: one thing, since adding someone already there leads to
// their role in the list. Whoever is not a curator reads the names and the roles, and who can change them.
function Members({
  brain,
  me: myId,
  curator,
  admin,
}: {
  brain: BrainInfo
  me: string
  curator: boolean
  admin: boolean
}) {
  const r = membersResource(brain.slug)
  // It may have changed while one was elsewhere in the web.
  useFresh(r)
  const said = useSaid()
  const [failed, setFailed] = useState<{ id: string; error: ApiError } | null>(null)
  const [who, setWho] = useState('')
  const [role, setRole] = useState('contributor')
  const [problem, setProblem] = useState<string | null>(null)
  const [addError, setAddError] = useState<ApiError | null>(null)
  const [adding, setAdding] = useState(false)
  const rows = r.data.value ? memberRows(r.data.value.members, myId) : undefined

  // Someone already in the list: the form says so and the keyboard goes to their role.
  const already = (m: MemberRow) => {
    setAddError(null)
    setProblem(S.already(m.name, m.role))
    requestAnimationFrame(() => document.getElementById(`role-${m.accountId}`)?.focus())
  }
  const add = async (e: Event) => {
    e.preventDefault()
    if (adding || !online.value) return
    setAddError(null)
    said.say(null)
    const v = who.trim()
    if (!v) {
      setProblem(S.needWho)
      document.getElementById('member-who')?.focus()
      return
    }
    const known = memberNamed(rows ?? [], v)
    if (known) return already(known)
    setProblem(null)
    setAdding(true)
    try {
      const out = await api.call<{ member: { name: string; role: string } }>('addMember', {
        path: { slug: brain.slug },
        body: { account: v, role },
      })
      setWho('')
      await r.reload()
      said.say(S.added(out.member.name, out.member.role))
    } catch (err) {
      const a = err as ApiError
      if (a.code === 'already_member') {
        // Added meanwhile by someone else: the list is read again and the row named.
        await r.reload()
        const row = memberNamed(memberRows(r.data.value?.members ?? [], myId), v)
        if (row) already(row)
        else setProblem(a.message)
      } else setAddError(a)
    } finally {
      setAdding(false)
    }
  }

  return (
    <>
      <Part id="members" title={S.membersHere} lead={S.membersLead}>
        <Said text={said.said} id="members-said" focus={said.focus} />
        {!rows ? (
          r.error.value ? (
            <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
          ) : (
            <Skeleton rows={2} />
          )
        ) : (
          <ul class="list">
            {rows.map((m) =>
              curator ? (
                <MemberItem
                  key={m.accountId}
                  m={m}
                  brain={brain}
                  failed={failed?.id === m.accountId ? failed.error : null}
                  onFailed={(id, e) => setFailed(e ? { id, error: e } : null)}
                  onSaved={async (text, you) => {
                    await r.reload()
                    said.say(text, true)
                    if (you) {
                      // What I may do here changed: the brain is read again (a non-curator is shown why).
                      invalidate(`brain:${brain.slug}:basic`)
                      invalidate('brains')
                    }
                  }}
                />
              ) : (
                <MemberLine key={m.accountId} m={m} />
              ),
            )}
          </ul>
        )}
        {curator || admin ? (
          <p>
            <a href={`/people?brain=${encodeURIComponent(brain.slug)}`}>{T.people.manageHere}</a>
          </p>
        ) : null}
        {curator ? null : (
          <p class="muted">
            {S.membersCannot(
              brain.name,
              (rows ?? []).filter((m) => m.role === 'curator').map((m) => m.name),
            )}
          </p>
        )}
      </Part>
      {curator ? (
        <Part id="add-member" title={S.add} lead={S.addLead}>
          <form class="settings-form" aria-label={S.add} onSubmit={add} noValidate>
            <FormAlert error={addError} />
            <div class="add-member">
              <Field
                id="member-who"
                label={S.who}
                value={who}
                problem={problem}
                autocomplete="off"
                autocapitalize="off"
                spellcheck={false}
                onValue={(v) => {
                  setWho(v)
                  if (problem) setProblem(null)
                }}
              />
              <div class="field">
                <label for="member-role">{S.newRole}</label>
                <select
                  id="member-role"
                  value={role}
                  aria-describedby={role === 'curator' ? 'member-role-hint' : undefined}
                  onChange={(e) => setRole(e.currentTarget.value)}
                >
                  {ROLES.map((x) => (
                    <option key={x} value={x}>
                      {T.people.roles[x]}
                    </option>
                  ))}
                </select>
                {role === 'curator' ? (
                  <span class="hint" id="member-role-hint">
                    {S.curatorNotService}
                  </span>
                ) : null}
              </div>
            </div>
            <div class="actions">
              <Button type="submit" pending={adding} pendingLabel={S.adding} blocked={blocked()}>
                {S.addButton}
              </Button>
            </div>
          </form>
        </Part>
      ) : null}
    </>
  )
}

export function MembersScreen({ slug }: { slug: string }) {
  const who = me().data.value
  const b = brainResource(slug)
  const brain = b.data.value?.brain
  return (
    <div class="settings members">
      <div class="title-row">
        <div class="title-group">
          <h1 class="title">{T.shell.members}</h1>
          {brain ? <span class="meta">{brain.name}</span> : null}
        </div>
      </div>
      {brain && who ? (
        <div class="settings-tab">
          <Members
            brain={{ slug: brain.slug, name: brain.name }}
            me={who.account.id}
            curator={brain.role === 'curator'}
            admin={who.account.isAdmin}
          />
        </div>
      ) : b.error.value ? (
        <ErrorState error={b.error.value} onRetry={() => void b.reload()} />
      ) : (
        <Skeleton rows={4} />
      )}
    </div>
  )
}
