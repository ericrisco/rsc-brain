// The last step of the setup (spec learning-memory D4 «El instalador pregunta por el proveedor de significado»). Who: the
// person who just made the installation. Job: decide whether texts may go to a provider, so that search finds things by what
// they mean from the first day. Done when: it is on, with the warning accepted here, by name; or left for later, which is
// said to the server so nobody is asked again. Risks: text leaving without meaning to (nothing goes until the warning of the
// one chosen is accepted); the key staying around (a password box, never a draft, gone once saved).
import { useEffect, useState } from 'preact/hooks'
import type { ApiError } from '../api/client.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { online } from '../session.ts'
import { Door } from '../shell/Door.tsx'
import { localizeMessage, T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Field } from '../ui/Field.tsx'
import { writeBlocked } from '../ui/state.ts'
import { ErrorState, FormAlert, Skeleton } from '../ui/states.tsx'
import { type Meaning, meaningResource, valueProblem } from './admin/Meaning.tsx'

export function SetupMeaning({ onDone }: { onDone: () => void }) {
  const M = T.setup.meaning
  const A = T.admin
  const r = meaningResource()
  const m = r.data.value
  const [choice, setChoice] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [accepted, setAccepted] = useState(false)
  const [pending, setPending] = useState<'on' | 'later' | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => {
    document.querySelector<HTMLElement>('.meaning-step h1')?.focus()
  }, [m !== undefined])
  const chosen = m?.providers.find((p) => p.name === choice) ?? null
  const ready = chosen !== null && m?.available.includes(chosen.name) === true
  const off = writeBlocked({ online: online.value, pending: false })
  const why = !chosen ? A.chooseFirst : !accepted ? A.acceptFirst : off

  const turnOn = async (e: Event) => {
    e.preventDefault()
    if (why || pending || !chosen) return
    const v = value.trim()
    // One the server already has, from its environment, needs nothing here.
    const bad = v === '' && ready ? null : valueProblem(chosen.needs, v)
    if (bad) {
      setProblem(bad)
      document.getElementById('setup-meaning-value')?.focus()
      return
    }
    setPending('on')
    setError(null)
    try {
      if (v !== '') {
        r.data.value = await api.call<Meaning>('setProvider', {
          path: { name: chosen.name },
          body: chosen.needs === 'key' ? { key: v } : { url: v },
        })
        setValue('')
      }
      r.data.value = await api.call<Meaning>('meaningOn', { body: { provider: chosen.name, accept: true } })
      onDone()
    } catch (x) {
      setError(x as ApiError)
    } finally {
      setPending(null)
    }
  }
  const later = async () => {
    if (pending) return
    setPending('later')
    try {
      r.data.value = await api.call<Meaning>('meaningOff')
    } catch {
      // It is off all the same: at most, Home asks once more.
    }
    onDone()
  }

  return (
    <Door wide brand={false}>
      <div class="key-step meaning-step">
        <p class="meta">
          <span class="step">4</span> {M.step}
        </p>
        <h1 class="title" tabIndex={-1}>
          {M.title}
        </h1>
        <p class="lead">{M.lead}</p>
        {!m ? (
          r.error.value ? (
            <>
              <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
              <div class="actions">
                <Button kind="quiet" onClick={onDone}>
                  {M.later}
                </Button>
              </div>
            </>
          ) : (
            <Skeleton rows={2} />
          )
        ) : (
          <form class="settings-form" noValidate onSubmit={turnOn}>
            <FormAlert error={error} />
            <fieldset class="choices">
              <legend>{M.which}</legend>
              {m.providers.map((p) => (
                <div class="pick" key={p.name}>
                  <input
                    type="radio"
                    name="setup-meaning"
                    id={`setup-meaning-${p.name}`}
                    value={p.name}
                    checked={choice === p.name}
                    aria-describedby={`setup-meaning-${p.name}-about`}
                    onChange={() => {
                      // Another one needs its own key and its own acceptance: the warning names it.
                      setChoice(p.name)
                      setAccepted(false)
                      setValue('')
                      setProblem(null)
                      setError(null)
                    }}
                  />
                  <label for={`setup-meaning-${p.name}`}>{p.label}</label>
                  <span class="reason" id={`setup-meaning-${p.name}-about`}>
                    {M.about(p.needs)}
                  </span>
                </div>
              ))}
            </fieldset>
            {chosen ? (
              <>
                {ready ? (
                  <p class="note">{M.alreadySet(chosen.label)}</p>
                ) : (
                  <Field
                    id="setup-meaning-value"
                    label={chosen.needs === 'key' ? A.apiKey(chosen.label) : A.address(chosen.label)}
                    hint={chosen.needs === 'key' ? A.apiKeyHint : A.addressHint}
                    type={chosen.needs === 'key' ? 'password' : 'url'}
                    autoComplete={chosen.needs === 'key' ? 'new-password' : 'off'}
                    spellcheck={false}
                    value={value}
                    problem={problem}
                    onValue={(x) => {
                      setValue(x)
                      if (problem) setProblem(null)
                    }}
                  />
                )}
                <div class="alert warn" role="note">
                  <p>{localizeMessage(m.warning)}</p>
                </div>
                <div class="pick">
                  <input
                    type="checkbox"
                    id="setup-meaning-accept"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.currentTarget.checked)}
                  />
                  <label for="setup-meaning-accept">{A.accept(chosen.label)}</label>
                </div>
              </>
            ) : null}
            <p class="meta">{M.without}</p>
            <div class="actions">
              <Button
                type="submit"
                kind="primary"
                pending={pending === 'on'}
                pendingLabel={A.saving}
                blocked={why}
              >
                {A.turnOn}
              </Button>
              <Button
                kind="quiet"
                pending={pending === 'later'}
                pendingLabel={T.states.pending}
                onClick={() => void later()}
              >
                {M.later}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Door>
  )
}
