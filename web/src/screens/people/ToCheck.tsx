// Before an administrator goes, whoever sends them away is told what they set up that outlives them: the outgoing mail, if
// they were the last to change it, and the services that work with a key they made. Nothing of it stops by itself.
import { useEffect, useState } from 'preact/hooks'
import { api } from '../../api/index.ts'
import { T } from '../../text.ts'

const P = T.people

type Checks = {
  mail: { at: string; host: string | null } | null
  services: Array<{ id: string; name: string }>
}

export function ToCheck({ id }: { id: string }) {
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
  if (!mail && !services.length) return null
  return (
    <div class="to-check" role="status">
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
