// The cleanup of what is blocked, with the permission of a person (spec rsc-brain-cleanup-with-permission): what is blocked.
// In the turn of the caller, as a Sleep: the list goes through the health of the whole wiki.
import { listBlocked } from '../../domain/wiki/cleanup-list.ts'
import { type Route, route } from '../router.ts'
import { inTurn } from '../turns.ts'
import { ctxOf } from './brains.ts'

export const cleanupRoutes: Route[] = [
  route('GET /v1/brains/:slug/cleanup', async (r) => ({
    body: await inTurn(r, () =>
      listBlocked(ctxOf(r), r.params.slug as string, (r.query.get('pages') ?? '').split(',')),
    ),
  })),
]
