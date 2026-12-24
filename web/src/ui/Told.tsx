// On the home: what the server told this person and they have not read (who curates their brains, who joined them, what a
// service did). Without mail this is the only place where they learn of it, so it waits until they say so: five at a time,
// and only those on screen count as read.
import { useState } from 'preact/hooks'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { online } from '../session.ts'
import { localizeMessage, T } from '../text.ts'
import { Button } from './Button.tsx'
import { writeBlocked } from './state.ts'

type Notice = { id: string; at: string; kind: string; text: string; read: boolean }
// `unread`: all there are to read, also those the list does not carry.
type Notices = { notices: Notice[]; unread: number }
const SHOWN = 5

// The people a service brought come as a list with their roles, which no whole sentence translates.
const wordsOf = (n: Notice) => {
  const text = localizeMessage(n.text)
  return n.kind === 'service.invited'
    ? text.replace(/\((curator|reader)\)/g, (_, role: string) => `(${T.people.roles[role] ?? role})`)
    : text
}

const noticesResource = () => resource<Notices>('me:notices', () => api.call<Notices>('notices'))

export function Told() {
  const r = noticesResource()
  useFresh(r)
  const [busy, setBusy] = useState(false)
  const mine = (r.data.value?.notices ?? []).filter((n) => !n.read)
  if (!mine.length) return null
  const shown = mine.slice(0, SHOWN)
  const more = (r.data.value?.unread ?? mine.length) - shown.length
  const read = async () => {
    setBusy(true)
    try {
      await api.call('noticesRead', { body: { ids: shown.map((n) => n.id) } })
    } catch {
      // Not marked: they are still here, to be read again.
    }
    await r.reload()
    setBusy(false)
    document.querySelector<HTMLElement>('h1')?.focus()
  }
  return (
    <section class="callout" aria-labelledby="told-title">
      <div>
        <h2 id="told-title">{T.told.title}</h2>
        <ul class="told">
          {shown.map((n) => (
            <li key={n.id}>
              {wordsOf(n)} <span class="meta">{T.date(n.at)}</span>
            </li>
          ))}
        </ul>
        {more > 0 ? <p class="meta">{T.told.more(more)}</p> : null}
      </div>
      <Button
        pending={busy}
        blocked={writeBlocked({ online: online.value, pending: false })}
        onClick={() => void read()}
      >
        {T.told.read}
      </Button>
    </section>
  )
}
