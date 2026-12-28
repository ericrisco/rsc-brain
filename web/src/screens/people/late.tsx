// What is being saved, and the answers that come late. Several things are saved at once, each with its own mark. An
// answer belongs to whom it is about: when their panel is no longer the one on screen, it names them, at the top of the
// panel there is or over the list, and it takes neither the keyboard nor the place of anything.
import { createContext } from 'preact'
import { useContext, useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { FormAlert } from '../../ui/states.tsx'
import { peopleResource } from './data.ts'
import type { Undo } from './Undo.tsx'

export type Note = { text?: string; error?: { message: string; howToProceed: string } }
export const LateNote = createContext<Note | null>(null)

export type Late = {
  // The text names whom it is about. `back`: how to undo it, offered only over the list.
  say: (text: string, back?: Undo | null) => void
  fail: (who: string, e: ApiError) => void
}

export function Noted({ note }: { note: Note | null }) {
  return (
    <>
      <p class="said ok" role="status">
        {note?.text}
      </p>
      <FormAlert error={note?.error ?? null} focus={false} />
    </>
  )
}
export const NotedHere = () => <Noted note={useContext(LateNote)} />

// What was saved is saved, but the list is the one from before.
export function NotRead() {
  const r = peopleResource()
  if (!r.error.value || !r.data.value) return null
  return (
    <div class="alert warn" role="alert">
      <span class="kind">{T.kind.warning}</span>
      <span>{T.people.notRead}</span>
      <Button pending={r.loading.value} onClick={() => void r.reload()}>
        {T.states.tryAgain}
      </Button>
    </div>
  )
}

// Whether this panel is still there, about the same one.
export function useHere(id: string): (id: string) => boolean {
  const at = useRef(id)
  at.current = id
  useEffect(
    () => () => {
      at.current = ''
    },
    [],
  )
  return (x) => at.current === x
}

// By whom it is about and what: what is saved of one is not marked on another.
export function useSaving(of: string) {
  const now = useRef(new Set<string>())
  const [, draw] = useState(0)
  const mine = `${of} `
  return {
    has: (key: string) => now.current.has(mine + key),
    any: () => [...now.current].some((k) => k.startsWith(mine)),
    start: (key: string) => {
      now.current.add(mine + key)
      draw((n) => n + 1)
    },
    end: (key: string) => {
      now.current.delete(mine + key)
      draw((n) => n + 1)
    },
  }
}
export type Saving = ReturnType<typeof useSaving>
