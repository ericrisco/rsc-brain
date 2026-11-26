import { itemEvidence, memoryHealth } from '../../domain/memory-health.ts'
import { type Route, route } from '../router.ts'
import { ctxOf } from './brains.ts'

// Memory health and the evidence of one item (spec learning-memory E, C2; plan §11.2.8).
export const memoryRoutes: Route[] = [
  route('GET /v1/brains/:slug/memory/health', async (r) => ({
    body: await memoryHealth(ctxOf(r), r.params.slug as string, { weeks: r.query.get('weeks') ?? undefined }),
  })),
  route('GET /v1/brains/:slug/items/:id/evidence', async (r) => ({
    body: await itemEvidence(ctxOf(r), r.params.slug as string, r.params.id as string),
  })),
]
