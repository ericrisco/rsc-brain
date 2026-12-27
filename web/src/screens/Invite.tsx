// Accept an invitation (spec B4 «Invitaciones», B6 «Accept invitation»). Who: a person invited by email,
// first time here. Job: create their account and get in. Done when: signed in at home. Risk: a link that
// expired or was used; the token leaking (it is taken out of the address at once and kept in memory).
// Someone already signed in is told what accepting does (it signs them out and continues as the invited
// person), and a link that no longer works leads them to their brains, not to a sign-in they do not need. When an account
// signs in with that email already, no other is made: they accept with it, signed in with it, and being so is not enough.

import { useEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import type { ApiError } from '../api/client.ts'
import { draft } from '../api/draft.ts'
import { api, forgetSession } from '../api/index.ts'
import { resetResources } from '../api/resource.ts'
import { useLinkToken } from '../lib/linkToken.ts'
import { signInPath } from '../lib/nav.ts'
import { branding, type Joined, justJoined, justNotGiven, me, type NotGiven, online } from '../session.ts'
import { Door } from '../shell/Door.tsx'
import { LinkProblem } from '../shell/LinkProblem.tsx'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Field } from '../ui/Field.tsx'
import { focusFieldOf } from '../ui/fieldOf.ts'
import { PasswordField } from '../ui/PasswordField.tsx'
import { writeBlocked } from '../ui/state.ts'
import { ErrorState, FormAlert, Skeleton } from '../ui/states.tsx'

type Invitation = {
  email: string
  // Somebody signs in here with it already.
  hasAccount?: boolean
  // And that account is deactivated.
  accountOff?: boolean
  installation: string
  brains: Array<{ slug: string; name: string; role: string }>
  isAdmin: boolean
  expiresAt: string
}

export function Invite() {
  const link = useLinkToken('invite')
  return <InvitationPage key={link.visit} token={link.token} spent={link.spend} again={link.visit > 0} />
}

function InvitationPage({
  token,
  spent,
  again,
}: {
  token: string | null
  spent: () => void
  // A link pasted into this tab after the page was open: the keyboard goes to the new title.
  again: boolean
}) {
  const { route } = useLocation()
  const who = me().data.value
  const title = useRef<HTMLHeadingElement>(null)
  const [inv, setInv] = useState<Invitation | null>(null)
  const [lookError, setLookError] = useState<ApiError | null>(null)
  const nameDraft = draft('invite.name', sessionStorage)
  const [name, setName] = useState(nameDraft.get())
  const [password, setPassword] = useState('')
  const [error, setError] = useState<ApiError | null>(null)
  const [onField, setOnField] = useState(false)
  const [pending, setPending] = useState(false)

  const look = async () => {
    if (!token) return
    setLookError(null)
    try {
      const r = await api.call<{ invitation: Invitation }>('inviteLook', { body: { token } })
      setInv(r.invitation)
    } catch (e) {
      setLookError(e as ApiError)
    }
  }
  useEffect(() => {
    void look()
  }, [])

  useEffect(() => {
    if (inv && again) title.current?.focus()
  }, [inv])

  const forward = who ? (
    <a class="button primary" href="/">
      {T.invite.goHome}
    </a>
  ) : (
    <>
      <span class="meta">{T.invite.haveAccount}</span>
      <a class="button" href="/sign-in">
        {T.invite.signIn}
      </a>
    </>
  )
  const signedIn = Boolean(who)
  const mail = branding().data.value?.canSendMail !== false
  if (!token) {
    return (
      <Door signedIn={signedIn}>
        <LinkProblem
          title={T.invite.invalidTitle}
          message={T.invite.noToken(mail)}
          how={T.invite.reload(mail)}
        >
          {forward}
        </LinkProblem>
      </Door>
    )
  }
  if (lookError) {
    return (
      <Door signedIn={signedIn}>
        {lookError.code === 'invitation_invalid' ? (
          <LinkProblem
            title={who ? T.invite.usedTitle : T.invite.invalidTitle}
            message={lookError.message}
            how={who ? undefined : lookError.howToProceed}
          >
            {forward}
          </LinkProblem>
        ) : (
          <ErrorState error={lookError} onRetry={() => void look()} />
        )}
      </Door>
    )
  }
  if (!inv) {
    return (
      <Door signedIn={signedIn}>
        <Skeleton rows={3} />
      </Door>
    )
  }

  const theirs = inv.hasAccount === true && who?.account.email === inv.email
  const submit = async (e: Event) => {
    e.preventDefault()
    if (pending || !online.value) return
    setPending(true)
    setError(null)
    try {
      const r = await api.call<{ brains?: Joined; notGiven?: NotGiven | null }>(
        theirs ? 'inviteJoin' : 'inviteAccept',
        { body: theirs ? { token } : { token, name, password } },
      )
      nameDraft.clear()
      spent()
      resetResources()
      justJoined.value = r.brains ?? []
      justNotGiven.value = r.notGiven ?? null
      route('/', true)
    } catch (err) {
      setError(err as ApiError)
      setOnField(focusFieldOf((err as ApiError).message))
    } finally {
      setPending(false)
    }
  }
  // To sign in with the account of that email. The link stays in this tab (linkToken.ts), for when they come back.
  const toSignIn = async () => {
    if (pending || !online.value) return
    if (who) {
      setPending(true)
      setError(null)
      try {
        await api.call('logout', { body: {}, quiet: true })
      } catch (err) {
        if ((err as ApiError).status !== 401) {
          setError(err as ApiError)
          setPending(false)
          return
        }
      }
      forgetSession()
    }
    route(signInPath('/invite'))
  }
  const blocked = writeBlocked({ online: online.value, pending: false })
  return (
    <Door signedIn={signedIn}>
      <div>
        <h1 class="title" tabIndex={-1} ref={title}>
          {T.invite.title}
        </h1>
        <p class="lead">{T.invite.lead(inv.installation || T.brandFallback)}</p>
      </div>
      <div class="invited">
        <p>
          <span class="meta">{T.invite.for} </span>
          <strong>{inv.email}</strong>
        </p>
        {inv.brains.length ? (
          <div>
            <p class="meta">{T.invite.brains}</p>
            <ul>
              {inv.brains.map((b) => (
                <li key={b.slug}>
                  <span class="brainname">{b.name}</span>
                  <span class="tag">{T.invite.role[b.role] ?? b.role}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p class="meta">{T.invite.noBrains}</p>
        )}
        {inv.isAdmin ? <p>{T.invite.admin}</p> : null}
        <p class="meta">{T.invite.expires(T.dateTime(inv.expiresAt))}</p>
      </div>
      {who && !inv.hasAccount ? (
        <p class="alert warn">
          <span class="kind">{T.kind.warning}</span>
          <span>{T.invite.otherAccount(who.account.name, inv.email)}</span>
        </p>
      ) : null}
      {inv.accountOff ? (
        <div class="form">
          <p>
            <strong>{T.invite.accountOff}</strong>
          </p>
          <p>{T.invite.accountOffHow}</p>
        </div>
      ) : inv.hasAccount ? (
        <form class="form" onSubmit={theirs ? submit : (e) => e.preventDefault()} noValidate>
          <FormAlert error={error} />
          {theirs ? (
            <p>{T.invite.joinWith(who?.account.name ?? '')}</p>
          ) : (
            <>
              <p>
                <strong>{T.invite.hasAccount}</strong>{' '}
                {who ? T.invite.ifYoursNow(who.account.name) : T.invite.ifYours}
              </p>
              <p class="muted">{T.invite.ifNotYours}</p>
            </>
          )}
          <div class="actions">
            {theirs ? (
              <Button
                type="submit"
                kind="primary"
                pending={pending}
                pendingLabel={T.invite.joining}
                blocked={blocked}
              >
                {T.invite.join}
              </Button>
            ) : (
              <Button kind="primary" pending={pending} blocked={blocked} onClick={() => void toSignIn()}>
                {T.invite.signIn}
              </Button>
            )}
          </div>
        </form>
      ) : (
        <form class="form" onSubmit={submit} noValidate>
          <FormAlert error={error} focus={!onField} />
          <Field
            label={T.invite.name}
            hint={T.invite.nameHint}
            name="name"
            autocomplete="name"
            required
            maxLength={80}
            value={name}
            onValue={(v) => {
              setName(v)
              nameDraft.set(v)
            }}
            autoFocus={!again}
          />
          <PasswordField
            label={T.invite.password}
            hint={T.setup.passwordHint}
            name="password"
            autocomplete="new-password"
            required
            minLength={12}
            maxLength={200}
            value={password}
            onValue={setPassword}
          />
          <input type="email" name="email" autocomplete="username" value={inv.email} hidden readOnly />
          <div class="actions">
            <Button
              type="submit"
              kind="primary"
              pending={pending}
              pendingLabel={T.invite.submitting}
              blocked={blocked}
            >
              {T.invite.submit}
            </Button>
          </div>
        </form>
      )}
    </Door>
  )
}
