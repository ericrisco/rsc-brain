// Sleep (spec rsc-brain-sleep): whether one is due; an agent opens one, or goes on with the one its key is doing, and closes it with a summary.
// All in the turn of the caller (turns.ts): each takes long, or waits with a connection for one that does, and nobody's calls
// may leave the other brains without an answer.
import { doneSleep, endSleep } from '../../domain/sleep.ts'
import { sleepStatus } from '../../domain/sleep-due.ts'
import { leaveCharge, takeCharge } from '../../domain/sleep-keeper.ts'
import { beginSleep } from '../../domain/sleep-pack.ts'
import { undoSleep } from '../../domain/wiki/undo-sleep.ts'
import { bool, compact, int, obj, reqStr, str, strList } from '../input.ts'
import { type Route, route } from '../router.ts'
import { inTurn } from '../turns.ts'
import { ctxIn, ctxOf } from './brains.ts'

export const sleepRoutes: Route[] = [
  route('GET /v1/brains/:slug/sleep', async (r) => ({
    body: await inTurn(r, () => sleepStatus(ctxOf(r), r.params.slug as string)),
  })),
  route('POST /v1/brains/:slug/sleep', async (r) => ({
    body: await inTurn(r, () =>
      beginSleep(
        ctxOf(r),
        r.params.slug as string,
        compact({ maxChars: int(obj(r.body), 'maxChars'), again: bool(obj(r.body), 'again') }),
      ),
    ),
  })),
  route('PUT /v1/brains/:slug/sleep/keeper', async (r) => ({
    body: await inTurn(r, () => takeCharge(ctxOf(r), r.params.slug as string)),
  })),
  route('DELETE /v1/brains/:slug/sleep/keeper', async (r) => ({
    body: await inTurn(r, () => leaveCharge(ctxOf(r), r.params.slug as string)),
  })),
  route('POST /v1/sleeps/:id/done', async (r) => {
    const b = obj(r.body)
    return {
      body: await inTurn(r, () =>
        doneSleep(
          ctxOf(r),
          r.params.id as string,
          compact({
            summary: reqStr(b, 'summary'),
            left: str(b, 'left'),
            requestKey: str(b, 'requestKey'),
          }),
        ),
      ),
    }
  }),
  route('POST /v1/sleeps/:id/end', async (r) => ({
    body: await inTurn(r, () => endSleep(ctxOf(r), r.params.id as string)),
  })),
  route('POST /v1/sleeps/:id/undo', async (r) => {
    const b = obj(r.body)
    return {
      body: await inTurn(r, () =>
        undoSleep(
          ctxIn(r, b),
          r.params.id as string,
          compact({
            comment: str(b, 'comment'),
            overwrite: strList(b, 'overwrite'),
            partial: bool(b, 'partial'),
            requestKey: str(b, 'requestKey', { max: 200 }),
          }),
        ),
      ),
    }
  }),
]
