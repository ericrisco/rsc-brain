// How Sleep is in a brain, as the web reads it (spec rsc-brain-sleep): a resource of its own, so it keeps nothing else waiting.
import { useEffect } from 'preact/hooks'
import { api } from '../../api/index.ts'
import { invalidate, resource } from '../../api/resource.ts'
import type { SettingsRead } from '../../lib/settings.ts'
import type { SleepStatus } from '../../lib/sleep.ts'

export const sleepResource = (slug: string) =>
  resource<SleepStatus>(`brain:${slug}:sleep`, () => api.call<SleepStatus>('sleep', { path: { slug } }))

// The settings of a brain, which its curators read.
export const settingsResource = (slug: string) =>
  resource<SettingsRead>(`brain:${slug}:settings`, () =>
    api.call<SettingsRead>('wikiSettings', { path: { slug } }),
  )

export const sleepSettingsHref = (slug: string) =>
  `/b/${encodeURIComponent(slug)}/settings/health#sleep-title`
export const lastSleepHref = (slug: string) => `/b/${encodeURIComponent(slug)}/memory#sleep`

// After undoing one: what tells of it, the wiki and what waits are read again.
export function sleepUndone(slug: string): void {
  for (const of of ['sleep', 'wiki', 'review', 'proposals', 'memory', 'overview'])
    invalidate(`brain:${slug}:${of}`)
  invalidate('brains')
}

// A link to a part that comes with its data: once it is there, the screen goes to it, and so does the keyboard.
export function useArrival(id: string, ready: boolean): void {
  useEffect(() => {
    if (!ready || location.hash !== `#${id}`) return
    // After the screen itself, which takes the keyboard to its heading (lib/screen.ts).
    const wait = setTimeout(() => {
      const el = document.getElementById(id)
      el?.scrollIntoView({ block: 'start' })
      el?.focus({ preventScroll: true })
    })
    return () => clearTimeout(wait)
  }, [ready])
}
