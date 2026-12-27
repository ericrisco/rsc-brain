// Deactivating says what ends now and what stays, and asks first (people and service accounts).
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { writeBlocked } from '../../ui/state.ts'
import { FormAlert } from '../../ui/states.tsx'
import { ToCheck } from './ToCheck.tsx'

const A = T.admin

type Deactivated = { brainsWithoutCurator: string[]; invitationsWithdrawn?: number }

export function DeactivateDialog({
  a,
  onClose,
  onDone,
  onLate,
}: {
  a: { id: string; name: string; kind?: string } | null
  onClose: () => void
  onDone: (out: Deactivated) => void
  // Refused when the question is no longer on screen.
  onLate?: (e: ApiError) => void
}) {
  const service = a?.kind === 'service'
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => setError(null), [a?.id])
  const asked = useRef<string | null>(null)
  asked.current = a?.id ?? null
  return (
    <Dialog open={a !== null} title={a ? A.deactivateTitle(a.name) : ''} onClose={onClose}>
      {a ? (
        <>
          <p>{service ? A.deactivateServiceLead(a.name) : A.deactivateLead(a.name)}</p>
          <p>{service ? A.deactivateServiceKeeps(a.name) : A.deactivateKeeps(a.name)}</p>
          {service ? null : <p>{T.people.invitesGo}</p>}
          {service ? null : <ToCheck id={a.id} goes={{ name: a.name, leave: onClose }} />}
          <FormAlert error={error} />
          <div class="actions">
            <Button
              kind="danger"
              pending={pending}
              pendingLabel={T.states.pending}
              blocked={writeBlocked({ online: online.value, pending: false })}
              onClick={async () => {
                setPending(true)
                setError(null)
                try {
                  onDone(
                    await api.call<Deactivated>('removeAccount', {
                      path: { id: a.id },
                    }),
                  )
                } catch (e) {
                  if (asked.current === a.id || !onLate) setError(e as ApiError)
                  else onLate(e as ApiError)
                } finally {
                  setPending(false)
                }
              }}
            >
              {A.deactivate(a.name)}
            </Button>
            <Button kind="quiet" onClick={onClose}>
              {T.settings.cancel}
            </Button>
          </div>
        </>
      ) : null}
    </Dialog>
  )
}
