// The cleanup of what is blocked, with the permission of a person (spec rsc-brain-cleanup-with-permission): what is blocked,
// and opening the cleanup with what they allowed. It is closed, ended and undone as a Sleep is (routes/sleep.ts). In the turn
// of the caller, as those: the list goes through the health of the whole wiki.
import { invalid } from '../../core/errors.ts'
import { listBlocked } from '../../domain/wiki/cleanup-list.ts'
import { openCleanup } from '../../domain/wiki/permit.ts'
import { bool, compact, obj, reqStr, strList } from '../input.ts'
import { type Route, route } from '../router.ts'
import { inTurn } from '../turns.ts'
import { ctxOf } from './brains.ts'

const names = (raw: string | null) => (raw ?? '').split(',')

export const cleanupRoutes: Route[] = [
  route('GET /v1/brains/:slug/cleanup', async (r) => ({
    body: await inTurn(r, () =>
      listBlocked(ctxOf(r), r.params.slug as string, {
        pages: names(r.query.get('pages')),
        proposals: names(r.query.get('proposals')),
        after: r.query.get('after') ?? '',
      }),
    ),
  })),
  route('POST /v1/brains/:slug/cleanup', async (r) => {
    const b = obj(r.body)
    const items: 'all' | string[] | undefined =
      b.items === 'all' ? 'all' : strList(b, 'items', { maxItems: 100, maxLen: 100 })
    if (items === undefined)
      throw invalid('"items" is required.', 'Send "all", or the ids of what the person agreed to.')
    return {
      body: await inTurn(r, () =>
        openCleanup(
          ctxOf(r),
          r.params.slug as string,
          compact({ list: reqStr(b, 'list'), items, words: reqStr(b, 'words'), again: bool(b, 'again') }),
          r.ask,
        ),
      ),
    }
  }),
]
