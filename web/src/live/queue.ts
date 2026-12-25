// Follows what waits in all the brains I curate while its list is open (spec rsc-brain-one-queue, C5). The feed says a mark
// of what waits; when it is not the one of the list on screen, the list and the numbers of the brains are asked for
// again. A hidden tab closes it. A feed the server cannot give now (too many are open) is asked for again after a while,
// and the list with it, so it never stays as it was.
import { useEffect, useState } from 'preact/hooks'
import { invalidate } from '../api/resource.ts'

const AGAIN_MS = 30_000

export type Heard = { total: number; mark: string }

// Whether what was heard asks for the list again: it is another one, and it was not asked for that already.
export const missed = (o: {
  heard: string | null
  shown: string | undefined
  asked: string | null
}): boolean => o.heard !== null && o.shown !== undefined && o.heard !== o.shown && o.heard !== o.asked

export const queueChanged = (): void => {
  invalidate('queue')
  invalidate('brains')
}

export function useQueueFeed(shown: string | undefined, counted: number | undefined): void {
  const [heard, setHeard] = useState<Heard | null>(null)
  const [asked, setAsked] = useState<string | null>(null)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    let es: EventSource | null = null
    let again: ReturnType<typeof setTimeout> | undefined
    const close = () => {
      clearTimeout(again)
      es?.close()
      es = null
    }
    const open = () => {
      if (es || document.hidden) return
      es = new EventSource('/v1/proposals/events')
      es.onmessage = (m) => {
        try {
          const h = JSON.parse(String(m.data)) as Partial<Heard>
          if (typeof h.mark === 'string' && typeof h.total === 'number')
            setHeard({ mark: h.mark, total: h.total })
        } catch {
          // Not a message of this feed.
        }
      }
      // The key ended: who I am is asked again, which leads to sign in.
      es.addEventListener('closed', () => {
        close()
        invalidate('me')
        queueChanged()
      })
      es.onerror = () => {
        // The browser comes back by itself from a cut; from a refusal it does not.
        if (es?.readyState !== EventSource.CLOSED) return
        close()
        again = setTimeout(() => {
          queueChanged()
          open()
        }, AGAIN_MS)
      }
    }
    const seen = () => (document.hidden ? close() : open())
    open()
    document.addEventListener('visibilitychange', seen)
    return () => {
      document.removeEventListener('visibilitychange', seen)
      close()
    }
  }, [])
  useEffect(() => {
    if (!heard || !missed({ heard: heard.mark, shown, asked })) return
    setAsked(heard.mark)
    queueChanged()
  }, [heard, shown, asked])
  // The counter says what the feed says, though its numbers were asked for a while ago.
  useEffect(() => {
    if (heard && counted !== undefined && heard.total !== counted) invalidate('brains')
  }, [heard])
}
