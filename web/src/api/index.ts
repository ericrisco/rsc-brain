// The client the screens use: the browser's fetch, and sign-in when a session ends.
import { signal } from '@preact/signals'
import { leftAdmin } from '../lib/flags.ts'
import { maintenanceOn } from '../lib/maintenance.ts'
import { textDrafts } from '../lib/settings.ts'
import { helpOpen, searchOpen } from '../shell/keys.ts'
import { createClient, type Upload, xhrFailure } from './client.ts'
import { clearDrafts } from './draft.ts'
import { lose, resetResources } from './resource.ts'

// Where the app should go next; the router follows it (an expired session, from anywhere).
export const goTo = signal<{ to: string; replace: boolean } | null>(null)

// Set when a session ended while the web was open, so the sign-in page can say so ("Your session
// ended."); a plain visit to sign-in says nothing.
export const sessionEnded = signal(false)

// What belonged to the session that is over: its data and the dialogs it had open (a search open when
// the session ended must not open again after signing in), and what it typed and did not send.
export function forgetSession(): void {
  resetResources()
  if (typeof sessionStorage !== 'undefined') clearDrafts(sessionStorage)
  textDrafts.clearAll()
  leftAdmin.value = false
  searchOpen.value = false
  helpOpen.value = false
}

// An upload by XMLHttpRequest: fetch cannot say how much of a body has gone yet.
const xhrUpload: Upload = (url, init, progress) =>
  new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open(init.method, url)
    x.withCredentials = true
    for (const [k, v] of Object.entries(init.headers)) x.setRequestHeader(k, v)
    x.upload.onprogress = (e) => progress?.(e.loaded, e.lengthComputable ? e.total : init.body.size)
    x.onload = () => resolve({ status: x.status, text: async () => x.responseText })
    x.onerror = () => {
      const f = xhrFailure(x, navigator.onLine !== false)
      if (f instanceof Error) reject(f)
      else resolve(f)
    }
    x.onabort = () => reject(new Error('aborted'))
    x.send(init.body)
  })

export const api = createClient({
  transport: (url, init) => fetch(url, init),
  upload: xhrUpload,
  onSignedOut: (to) => {
    // Already on the way to sign-in (another request ended first): keep the address it carries.
    if (location.pathname === '/sign-in') return
    // What the web knew belongs to a session that is over: forgotten before leaving, so the sign-in page
    // asks "who am I" anew and shows its form, instead of sending the person straight back (a loop).
    forgetSession()
    sessionEnded.value = true
    goTo.value = { to, replace: true }
  },
  here: () => location.pathname + location.search,
  // Nothing of a brain stays on screen, nor for when it is opened again, once it says one is not in it.
  onBrainGone: (slug, why) => lose(`brain:${slug}:`, why),
  onMaintenance: () => {
    maintenanceOn.value = true
  },
})
