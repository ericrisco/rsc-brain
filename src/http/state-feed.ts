// A stream that says how something is, and says it again each time it changes (Server-Sent Events): what waits in all the
// brains a person curates (spec rsc-brain-one-queue, C5). It has no history: whoever comes back hears how it is now. The
// key is worked out again before each look, so what it may see is always what it may see at that moment, and a revoked
// one, or one that may no longer look, ends the stream with a "closed" event, as the feed of a brain does (routes/events.ts).
import { bearer, type Principal, resolveKey } from '../auth/principal.ts'
import { AppError } from '../core/errors.ts'
import type { Req, StreamOut } from './router.ts'

export async function whileKeyLasts(
  r: Req,
  out: StreamOut,
  release: () => void,
  look: (who: Principal) => Promise<unknown>,
): Promise<void> {
  const key = bearer(r.headers.authorization)
  let gone = out.closed()
  let wake: () => void = () => {}
  out.onClose(() => {
    gone = true
    wake()
  })
  const beat = setInterval(() => out.write(': ping\n\n'), r.timings.heartbeatMs)
  let told = ''
  try {
    out.write(': following\n\n')
    while (!gone && !out.closed()) {
      const now = JSON.stringify(
        await look(await resolveKey(r.db, key ?? r.cookie, r.clock(), key ? 'bearer' : 'cookie')),
      )
      if (now !== told) out.write(`data: ${now}\n\n`)
      told = now
      if (gone) break
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, r.timings.recheckMs)
        wake = () => {
          clearTimeout(t)
          resolve()
        }
      })
    }
  } catch (err) {
    const [reason, message] =
      err instanceof AppError
        ? [err.code, `${err.message} ${err.howToProceed}`]
        : ['internal', 'The stream stopped on an error; reconnect.']
    out.write(`event: closed\ndata: ${JSON.stringify({ reason, message })}\n\n`)
  } finally {
    clearInterval(beat)
    release()
  }
}
