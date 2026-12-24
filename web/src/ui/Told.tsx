// On the home: the changes to who curates this person's brains, or joins them as the administration, that the server told
// them and they have not read. Without mail this is the only place where they learn of it, so it waits until they say so.
import { useState } from 'preact/hooks'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { online } from '../session.ts'
import { localizeMessage, T } from '../text.ts'
import { Button } from './Button.tsx'
import { writeBlocked } from './state.ts'

type Notice = { id: string; at: string; kind: string; text: string; read: boolean }
const KINDS = ['curators.changed', 'admin.joined']
const SHOWN = 5

const noticesResource = () =>
  resource<{ notices: Notice[] }>('me:notices', () => api.call<{ notices: Notice[] }>('notices'))

export function Told() {
  const r = noticesResource()
  useFresh(r)
  const [busy, setBusy] = useState(false)
  const mine = (r.data.value?.notices ?? []).filter((n) => !n.read && KINDS.includes(n.kind))
  if (!mine.length) return null
  const read = async () => {
    setBusy(true)
    try {
      await api.call('noticesRead')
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
          {mine.slice(0, SHOWN).map((n) => (
            <li key={n.id}>
              {localizeMessage(n.text)} <span class="meta">{T.date(n.at)}</span>
            </li>
          ))}
        </ul>
        {mine.length > SHOWN ? <p class="meta">{T.told.more(mine.length - SHOWN)}</p> : null}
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
