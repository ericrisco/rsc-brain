// The moving picture of the doors: whether it moves (the person's choice, remembered in this browser only, and
// the system's «less motion», which always wins), and what on the form it may answer to.
import { signal } from '@preact/signals'

export const SCENE_KEY = 'rscb.scene'
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void }

const browserStore = (): Store | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

// Paused only when this browser says so; a blocked storage or an unknown word is not a choice.
export function readPaused(store: Store | null = browserStore()): boolean {
  try {
    return store?.getItem(SCENE_KEY) === 'paused'
  } catch {
    return false
  }
}

export const paused = signal(readPaused())

export function setPaused(on: boolean, store: Store | null = browserStore()): void {
  paused.value = on
  try {
    store?.setItem(SCENE_KEY, on ? 'paused' : 'moving')
  } catch {
    // A blocked storage only means the choice is not remembered.
  }
}

export const moves = (pausedByPerson: boolean, lessMotion: boolean) => !pausedByPerson && !lessMotion

// Only the email may wake the scene. A password, a code or anything else never does, not even a password shown
// as text: what moves on the screen must not tell how long it is.
export const wakes = (field: { type?: string; readOnly?: boolean } | null): boolean =>
  field?.type === 'email' && field.readOnly !== true
