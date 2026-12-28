// Before somebody goes, whoever sends them away is told what outlives them: the open invitation for an email they put on
// themselves; and of an administrator, the outgoing mail, if they were the last to change it, and the services that work with
// a key they made. Nothing of it stops by itself.
import { useEffect, useState } from 'preact/hooks'
import { api } from '../../api/index.ts'
import { T } from '../../text.ts'

const P = T.people

type Checks = {
  staysOpen?: { id: string; email: string } | null
  mail: { at: string; host: string | null } | null
  services: Array<{ id: string; name: string }>
}

// `goes`: they are being deactivated, which withdraws what waits for their email, but not for one they put on themselves.
export function ToCheck({ id, goes }: { id: string; goes?: { name: string; leave: () => void } }) {
  const [found, setFound] = useState<Checks | 'failed' | null>(null)
  useEffect(() => {
    let here = true
    setFound(null)
    api.call<Checks>('toCheck', { path: { id } }).then(
      (c) => here && setFound(c),
      () => here && setFound('failed'),
    )
    return () => {
      here = false
    }
  }, [id])
  if (found === 'failed') return <p role="status">{P.checkFailed}</p>
  if (!found) return <p class="muted">{P.checking}</p>
  const { mail, services } = found
  const staysOpen = goes ? found.staysOpen : null
  if (!mail && !services.length && !staysOpen) return null
  return (
    <div class="to-check" role="status">
      {goes && staysOpen ? (
        <p class="breaks">
          {P.inviteStays(staysOpen.email, goes.name)}{' '}
          <a href={`/people?who=${encodeURIComponent(staysOpen.id)}`} onClick={goes.leave}>
            {P.inviteStaysGo}
          </a>
        </p>
      ) : null}
      {mail ? (
        <p>
          {mail.host ? P.checkMail(T.dateTime(mail.at), mail.host) : P.checkMailOff(T.dateTime(mail.at))}{' '}
          <a href="/admin/email">{P.checkMailGo}</a>
        </p>
      ) : null}
      {services.length ? (
        <>
          <p>{P.checkKeys}</p>
          <ul>
            {services.map((s) => (
              <li key={s.id}>{s.name}</li>
            ))}
          </ul>
          <p>
            <a href="/admin/services">{P.checkKeysGo}</a>
          </p>
        </>
      ) : null}
    </div>
  )
}
