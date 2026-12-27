// A person's own name, changed where it is read: the profile, and their own card in People (spec own-email-and-address,
// D15 and D16). No password: it opens nothing. Whose it is, only the server's session says.
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../api/client.ts'
import { api } from '../api/index.ts'
import { invalidate } from '../api/resource.ts'
import { nameProblem } from '../lib/profile.ts'
import { me, online } from '../session.ts'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Field } from '../ui/Field.tsx'
import { writeBlocked } from '../ui/state.ts'
import { FormAlert } from '../ui/states.tsx'

const P = T.profile

export function OwnName({
  name,
  land = false,
  onSaved,
  onCancel,
}: {
  name: string
  // Opened by a button: the keyboard goes to the box.
  land?: boolean
  onSaved?: () => void
  onCancel?: () => void
}) {
  const [v, setV] = useState(name)
  const [problem, setProblem] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [pending, setPending] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (land) document.getElementById('own-name')?.focus()
  }, [])
  useEffect(() => {
    if (said) status.current?.focus()
  }, [said])
  const submit = async (e: Event) => {
    e.preventDefault()
    if (pending || !online.value) return
    const p = nameProblem(v)
    setProblem(p)
    setError(null)
    setSaid(null)
    if (p) return document.getElementById('own-name')?.focus()
    setPending(true)
    try {
      const r = await api.call<{ name: string }>('changeName', { body: { name: v } })
      setV(r.name)
      // Saved: whatever is read again meanwhile is not waited for.
      void me().reload()
      // Wherever the web shows who did what.
      for (const k of ['people:', 'brain', 'admin:']) invalidate(k)
      if (onSaved) onSaved()
      else setSaid(P.nameSaved(r.name))
    } catch (err) {
      setError(err as ApiError)
    } finally {
      setPending(false)
    }
  }
  return (
    <form class="form own-name" aria-label={P.nameForm} onSubmit={submit} noValidate>
      <FormAlert error={error} />
      <Field
        id="own-name"
        label={P.yourName}
        name="name"
        autocomplete="name"
        maxLength={80}
        value={v}
        problem={problem}
        onValue={(x) => {
          setV(x)
          setProblem(null)
          setSaid(null)
        }}
      />
      <p role="status" class="said ok breaks" tabIndex={-1} ref={status}>
        {said}
      </p>
      <div class="actions">
        <Button
          type="submit"
          kind="primary"
          pending={pending}
          pendingLabel={T.admin.saving}
          blocked={writeBlocked({ online: online.value, pending: false })}
        >
          {P.saveName}
        </Button>
        {onCancel ? (
          <Button kind="quiet" onClick={onCancel}>
            {P.cancel}
          </Button>
        ) : null}
      </div>
    </form>
  )
}
