// Who is in charge of the Sleep of a brain, in its settings (spec rsc-brain-sleep, «Un encargado»): a service puts itself in
// charge, and a curator takes it out, asked first.
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Dialog } from '../../ui/Dialog.tsx'
import { ErrorState, FormAlert, Skeleton } from '../../ui/states.tsx'
import { blockedNow } from '../wiki/common.tsx'
import { sleepResource } from './data.ts'

export function SleepKeeper({ slug }: { slug: string }) {
  const r = sleepResource(slug)
  useFresh(r)
  const z = T.sleep
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (said) status.current?.focus()
  }, [said])
  const data = r.data.value
  const keeper = data?.keeper
  const remove = async (who: string) => {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      await api.call('removeKeeper', { path: { slug } })
      setOpen(false)
      await r.reload()
      setSaid(z.removed(who))
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setPending(false)
    }
  }
  return (
    <div class="sleep-charge">
      <h3>{z.charge}</h3>
      <p class="said ok" role="status" tabIndex={-1} ref={status}>
        {said}
      </p>
      {!data ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
        ) : (
          <Skeleton rows={1} />
        )
      ) : keeper ? (
        <>
          <p>
            {keeper.late && data.since
              ? z.keeperLate(keeper.by.name, T.dateTime(data.since))
              : `${z.keeper(keeper.by.name, T.date(keeper.since))} ${z.chargeNote}`}
          </p>
          <div class="actions">
            <Button blocked={blockedNow(false)} onClick={() => setOpen(true)}>
              {z.remove}
            </Button>
          </div>
          <Dialog
            open={open}
            title={z.removeTitle(keeper.by.name)}
            onClose={() => setOpen(false)}
            locked={pending}
          >
            <p>{z.removeLead}</p>
            <FormAlert error={error} />
            <div class="actions">
              <Button
                kind="danger"
                pending={pending}
                pendingLabel={z.removing}
                blocked={blockedNow(false)}
                onClick={() => void remove(keeper.by.name)}
              >
                {z.removeDo}
              </Button>
              <Button kind="quiet" onClick={() => setOpen(false)}>
                {T.review.cancel}
              </Button>
            </div>
          </Dialog>
        </>
      ) : (
        <p>{z.chargeNobody}</p>
      )}
    </div>
  )
}
