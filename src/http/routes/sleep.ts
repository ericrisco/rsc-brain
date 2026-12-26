// Sleep (spec rsc-brain-sleep): whether one is due; an agent opens one, or goes on with the one its key is doing, and closes it with a summary.
import { doneSleep, endSleep } from '../../domain/sleep.ts'
import { sleepStatus } from '../../domain/sleep-due.ts'
import { beginSleep } from '../../domain/sleep-pack.ts'
import { compact, int, obj, reqStr, str } from '../input.ts'
import { type Route, route } from '../router.ts'
import { inTurn } from '../turns.ts'
import { ctxOf } from './brains.ts'

export const sleepRoutes: Route[] = [
  route('GET /v1/brains/:slug/sleep', async (r) => ({
    body: await inTurn(r, () => sleepStatus(ctxOf(r), r.params.slug as string)),
  })),
  route('POST /v1/brains/:slug/sleep', async (r) => ({
    body: await inTurn(r, () =>
      beginSleep(ctxOf(r), r.params.slug as string, compact({ maxChars: int(obj(r.body), 'maxChars') })),
    ),
  })),
  route('POST /v1/sleeps/:id/done', async (r) => {
    const b = obj(r.body)
    return {
      body: await doneSleep(
        ctxOf(r),
        r.params.id as string,
        compact({
          summary: reqStr(b, 'summary'),
          left: str(b, 'left'),
          requestKey: str(b, 'requestKey'),
        }),
      ),
    }
  }),
  route('POST /v1/sleeps/:id/end', async (r) => ({
    body: await endSleep(ctxOf(r), r.params.id as string),
  })),
]
