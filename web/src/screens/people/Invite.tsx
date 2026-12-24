// Inviting, in the panel: the emails as chips, the brains they join, and the button. Whoever already has an account is
// not invited: they are added to the brains at once. What was typed waits here while the person looks at someone else
// in the list; the links made stay until they say it is done.
import { useId, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { emailsOf, type Managed } from '../../lib/people.ts'
import { branding, me, online } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { CopyButton } from '../../ui/CopyButton.tsx'
import { Icon } from '../../ui/icons.tsx'
import { LocalOnly } from '../../ui/LocalOnly.tsx'
import { FormAlert } from '../../ui/states.tsx'
import { blocked } from '../admin/parts.tsx'
import { changed } from './data.ts'
import { type Invited, linkOf } from './Invited.tsx'
import { type Late, useHere } from './late.tsx'
import { LinkBox, type Links } from './links.tsx'
import { BrainPicker, type Chosen } from './parts.tsx'
import { Side } from './Side.tsx'

const P = T.people

// `typing`: what is in the box and is not an email of the list yet.
export type Draft = {
  emails: string[]
  typing: string
  brains: Chosen
  isAdmin: boolean
  canCreate: boolean
}
export const emptyDraft = (brain?: string): Draft => ({
  emails: [],
  typing: '',
  brains: brain ? { [brain]: 'contributor' } : {},
  isAdmin: false,
  canCreate: false,
})
// `kept`: who was in a brain already, whose role was left as it was; `noRights`: who had an account, so got no rights.
export type Made = {
  links: string[]
  sent: string[]
  added: string[]
  kept: Array<{ email: string; brain: string; role: string | null }>
  noRights: string[]
}

const isEmail = (v: string) => emailsOf(v).emails.length === 1

function EmailChips({
  value,
  text,
  onChange,
  onType,
  problem,
  hint,
  known,
  sending,
}: {
  value: string[]
  text: string
  // From those there are when it is applied.
  onChange: (of: (v: string[]) => string[]) => void
  onType: (v: string) => void
  problem: string | null
  hint: string
  known: ReadonlySet<string>
  // The box may go at any moment, with someone half way through an email: that stays as it is.
  sending: boolean
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  // What is in the box becomes chips: an email that is not one too, marked, so it is seen and taken out or typed again.
  const take = (v: string) => {
    const { emails, bad } = emailsOf(v)
    if ([...emails, ...bad].some((e) => !value.includes(e)))
      onChange((there) => [...new Set([...there, ...emails, ...bad])])
    onType('')
  }
  return (
    <div class="field">
      <label for={id}>{P.emails}</label>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a press beside the chips puts the keyboard in the box, as in any field */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the box itself takes the keyboard */}
      <div
        class="chips-field"
        data-invalid={problem ? '' : undefined}
        onClick={(e) => {
          if (e.target === e.currentTarget) input.current?.focus()
        }}
      >
        {value.map((e) => (
          <span
            key={e}
            class="email-chip"
            data-bad={isEmail(e) ? undefined : ''}
            data-known={known.has(e) ? '' : undefined}
          >
            <span>{e}</span>
            <button
              type="button"
              aria-label={P.dropEmail(e)}
              onClick={() => {
                onChange((there) => there.filter((x) => x !== e))
                input.current?.focus()
              }}
            >
              <Icon name="close" size={14} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={id}
          type="text"
          inputMode="email"
          name="emails"
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          data-land
          value={text}
          aria-invalid={problem ? 'true' : undefined}
          aria-describedby={`${id}-hint${problem ? ` ${id}-problem` : ''}`}
          onInput={(e) => {
            const v = e.currentTarget.value
            if (/[\s,;]$/.test(v) && v.trim()) take(v)
            else onType(v)
          }}
          onPaste={(e) => {
            const v = e.clipboardData?.getData('text') ?? ''
            if (!/[\s,;@]/.test(v.trim())) return
            e.preventDefault()
            take(`${text}${v}`)
          }}
          onBlur={() => {
            if (text.trim() && !(sending && !isEmail(text))) take(text)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && text.trim()) {
              e.preventDefault()
              take(text)
            } else if (e.key === 'Backspace' && !text && value.length) onChange((there) => there.slice(0, -1))
          }}
        />
      </div>
      <span id={`${id}-hint`} class="hint">
        {hint}
      </span>
      {problem ? (
        <span id={`${id}-problem`} class="problem" role="alert">
          {problem}
        </span>
      ) : null}
    </div>
  )
}

export function InvitePanel({
  managed,
  canInvite,
  draft,
  setDraft,
  made,
  setMade,
  links,
  land,
  late,
  onClose,
}: {
  managed: Managed
  // Whether this person may bring in someone new; otherwise only whoever has an account.
  canInvite: boolean
  draft: Draft
  setDraft: (to: (d: Draft) => Draft) => void
  made: Made | null
  setMade: (m: Made | null) => void
  links: Links
  land: number
  late: Late
  onClose: () => void
}) {
  const admin = managed.scope === 'installation'
  const meId = me().data.value?.account.id
  const mail = branding().data.value?.canSendMail !== false
  const [problem, setProblem] = useState<string | null>(null)
  const [brainProblem, setBrainProblem] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState(false)
  // Emails the server said have an account (a curator cannot see that in the list).
  const [told, setTold] = useState<string[]>([])
  const brains = managed.brains.filter((b) => b.status !== 'archived')
  const accounts = new Map(
    managed.people.flatMap((p) => (p.email ? [[p.email.toLowerCase(), p] as const] : [])),
  )
  const has = (e: string) => accounts.has(e) || told.includes(e)
  const known = new Set(canInvite ? draft.emails.filter(has) : [])
  const fresh = draft.emails.length - known.size
  const title = canInvite ? P.invite : P.addSomeone
  const here = useHere('invite')

  // What an earlier try that stopped half way had added, so the next one does not take it for someone already there.
  const done = useRef(new Set<string>())
  const addAll = async (emails: string[], grants: Array<[string, string]>) => {
    const kept: Made['kept'] = []
    for (const email of emails) {
      const already = new Map(accounts.get(email)?.brains.map((b) => [b.slug, b.role]))
      for (const [slug, role] of grants) {
        const at = `${email} ${slug}`
        if (done.current.has(at)) continue
        const brain = managed.brains.find((b) => b.slug === slug)?.name ?? slug
        const has = already.get(slug)
        if (has) {
          kept.push({ email, brain, role: has })
          continue
        }
        try {
          await api.call('addMember', { path: { slug }, body: { account: email, role } })
          done.current.add(at)
        } catch (e) {
          if ((e as ApiError).code !== 'already_member') throw e
          kept.push({ email, brain, role: null })
        }
      }
    }
    return { kept, added: emails.filter((e) => grants.some(([slug]) => done.current.has(`${e} ${slug}`))) }
  }
  const submit = async (e: Event) => {
    e.preventDefault()
    if (pending || !online.value) return
    setError(null)
    const { emails } = draft
    const bad = emails.find((x) => !isEmail(x))
    const grants = Object.entries(draft.brains)
    const p =
      bad !== undefined
        ? P.need.bad(bad)
        : emails.length === 0
          ? P.need.none
          : emails.length > 50
            ? P.need.many
            : null
    setProblem(p)
    if (p) {
      document.querySelector<HTMLInputElement>('.chips-field input')?.focus()
      return
    }
    const b =
      grants.length > 0
        ? null
        : !admin || !canInvite
          ? P.need.brain
          : known.size
            ? P.need.brainFor([...known].join(', '))
            : null
    setBrainProblem(b)
    if (b) {
      document.querySelector<HTMLInputElement>('.brain-picker input')?.focus()
      return
    }
    setPending(true)
    const inside = new Set(canInvite ? emails.filter(has) : emails)
    let out: Invited[] = []
    // Whoever was written while this was on its way waits for the next one, with the brains and rights on screen.
    const leaving = (d: Draft, stay: string[] = []): Draft => {
      const rest = [...stay, ...d.emails.filter((x) => !emails.includes(x))]
      return rest.length || d.typing ? { ...d, emails: rest } : emptyDraft()
    }
    try {
      // The server names one email with an account at a time: each is set aside to be added, and the rest invited.
      for (;;) {
        const rest = emails.filter((x) => !inside.has(x))
        if (!rest.length) break
        try {
          const r = await api.call<{ invitations: Invited[] }>('invite', {
            body: {
              emails: rest,
              brains: grants.map(([slug, role]) => ({ slug, role })),
              ...(admin ? { isAdmin: draft.isAdmin, canCreateBrains: draft.canCreate } : {}),
            },
          })
          out = r.invitations
          break
        } catch (err) {
          const a = err as ApiError
          const who = a.code === 'email_taken' ? rest.find((x) => a.message.startsWith(`${x} `)) : undefined
          if (!who) throw err
          inside.add(who)
          setTold((t) => [...t, who])
          if (!grants.length) {
            setBrainProblem(P.need.brainFor(who))
            return
          }
        }
      }
      const byHand = out.filter((i) => !i.mailed)
      links.put(byHand.map((i) => linkOf(i, mail)))
      const now: Made = {
        links: [...(made?.links ?? []), ...byHand.map((i) => i.id)],
        sent: [...(made?.sent ?? []), ...out.filter((i) => i.mailed).map((i) => i.email)],
        added: [],
        kept: [],
        noRights: admin && (draft.isAdmin || draft.canCreate) ? [...inside] : [],
      }
      // The links are safe before anything else can fail.
      if (out.length) setMade(now)
      const all = { ...now, ...(await addAll([...inside], grants)) }
      setMade(all)
      done.current = new Set()
      setDraft((d) => leaving(d))
      if (!here('invite'))
        late.say(
          [
            out.some((i) => i.mailed)
              ? P.doneSent(
                  out
                    .filter((i) => i.mailed)
                    .map((i) => i.email)
                    .join(', '),
                )
              : '',
            all.added.length ? P.doneAdded(all.added.join(', ')) : '',
            byHand.length ? P.linksWait(byHand.length) : '',
          ]
            .filter(Boolean)
            .join(' '),
        )
      setTold([])
    } catch (err) {
      if (here('invite')) setError(err as ApiError)
      else late.fail(title, err as ApiError)
      if (out.length) setDraft((d) => leaving(d, [...inside]))
    } finally {
      setPending(false)
      await changed(false)
      // Only if what had the keyboard went with the form: whoever is at the list goes on there.
      if (here('invite'))
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) document.getElementById('side-title')?.focus()
        })
    }
  }

  if (made && !error) {
    const mine = made.links.flatMap((id) => {
      const x = links.of(id)
      return x ? [x] : []
    })
    return (
      <Side
        title={P.doneTitle}
        land={land}
        onClose={onClose}
        foot={
          // Of its own: were its buttons turned into the one that sends, the same press would send who is waiting.
          <div class="actions" key="made">
            <Button
              kind="primary"
              onClick={() => {
                for (const id of made.links) links.drop(id)
                setMade(null)
                onClose()
              }}
            >
              {P.done}
            </Button>
            <Button
              kind="quiet"
              onClick={() => {
                for (const id of made.links) links.drop(id)
                setMade(null)
                requestAnimationFrame(() =>
                  document.querySelector<HTMLElement>('.chips-field input')?.focus(),
                )
              }}
            >
              {canInvite ? P.again : P.againAdd}
            </Button>
          </div>
        }
      >
        <div role="status" class="made">
          {made.sent.length ? <p>{P.doneSent(made.sent.join(', '))}</p> : null}
          {made.added.length ? <p>{P.doneAdded(made.added.join(', '))}</p> : null}
          {made.kept.map((k) => (
            <p key={`${k.email} ${k.brain}`}>
              {k.role ? P.doneKept(k.email, P.roles[k.role] ?? k.role, k.brain) : P.doneIn(k.email, k.brain)}
            </p>
          ))}
          {made.noRights.length ? <p>{P.doneNoRights(made.noRights.join(', '))}</p> : null}
          {made.kept.length || made.noRights.length ? <p class="meta">{P.doneInstead}</p> : null}
          {mine.length ? <p>{P.doneLinks(mine.length)}</p> : null}
        </div>
        {mine.length > 1 ? (
          <div class="copy-all">
            <CopyButton text={mine.map((x) => `${x.who}\n${x.link}`).join('\n\n')} label={P.copyAll} />
          </div>
        ) : null}
        {mine.map((x) => (
          <LinkBox key={x.of} x={x} />
        ))}
        {mine.length ? <p class="meta">{P.doneOnce}</p> : null}
      </Side>
    )
  }
  return (
    <Side
      title={title}
      land={land}
      onClose={onClose}
      foot={
        <div class="invite-foot" key="form">
          <p class="meta">
            {!canInvite || (known.size && !fresh) ? P.quietAdd : mail ? P.quietMail : P.quietLink}
          </p>
          <Button
            type="submit"
            form="invite-form"
            kind="primary"
            pending={pending}
            pendingLabel={canInvite ? P.sending : T.settings.adding}
            blocked={blocked()}
          >
            {!canInvite || (known.size && !fresh)
              ? P.add(draft.emails.length)
              : mail
                ? P.send(fresh)
                : P.create(fresh)}
          </Button>
        </div>
      }
    >
      <form id="invite-form" class="form" aria-label={title} onSubmit={submit} noValidate>
        {canInvite && branding().data.value?.localOnly ? <LocalOnly /> : null}
        <FormAlert error={error} />
        <EmailChips
          value={draft.emails}
          problem={problem}
          hint={canInvite ? P.emailsHint : P.addHint}
          known={known}
          sending={pending}
          text={draft.typing}
          onType={(typing) => setDraft((d) => ({ ...d, typing }))}
          onChange={(of) => {
            setDraft((d) => ({ ...d, emails: of(d.emails) }))
            setProblem(null)
          }}
        />
        {admin && draft.emails.some((e) => accounts.get(e)?.id === meId) ? (
          <p class="note-known">{P.curatorsTold}</p>
        ) : null}
        {known.size ? <p class="note-known">{P.hasAccount([...known].join(', '))}</p> : null}
        <fieldset class="invite-brains" aria-describedby={brainProblem ? 'brains-problem' : undefined}>
          <legend>
            {P.brains}{' '}
            {admin && canInvite && brains.length ? <span class="meta">{P.brainsLater}</span> : null}
          </legend>
          {brains.length ? (
            <BrainPicker
              brains={brains}
              chosen={draft.brains}
              onChange={(c) => {
                setDraft((d) => ({ ...d, brains: c }))
                setBrainProblem(null)
              }}
            />
          ) : (
            <p class="muted">{P.noBrains}</p>
          )}
          {brainProblem ? (
            <span id="brains-problem" class="problem" role="alert">
              {brainProblem}
            </span>
          ) : null}
        </fieldset>
        {admin ? (
          <details class="more-options" open={draft.isAdmin || draft.canCreate}>
            <summary>
              <Icon name="right" size={18} />
              {P.options}
            </summary>
            <label class="check">
              <input
                type="checkbox"
                checked={draft.isAdmin}
                onChange={(e) => {
                  const isAdmin = e.currentTarget.checked
                  setDraft((d) => ({ ...d, isAdmin }))
                }}
              />
              <span>
                {P.optionAdmin}
                <span class="meta">{P.isAdminHint}</span>
              </span>
            </label>
            <label class="check">
              <input
                type="checkbox"
                checked={draft.canCreate || draft.isAdmin}
                disabled={draft.isAdmin}
                onChange={(e) => {
                  const canCreate = e.currentTarget.checked
                  setDraft((d) => ({ ...d, canCreate }))
                }}
              />
              <span>
                {P.optionCreate}
                <span class="meta">{P.canCreateHint}</span>
              </span>
            </label>
          </details>
        ) : null}
      </form>
    </Side>
  )
}
