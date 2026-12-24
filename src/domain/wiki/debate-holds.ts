// Whether a known debate still holds. What a person marked does. What a key marked does not while either page is a
// person's to judge: protected, or a live correction points at it (spec rsc-brain-health-for-agents). It is worked out
// when it is read, so however the page came to be one, everybody who asks sees the same.
import { vigentEntry } from '../lapse.ts'

// A live correction names the page in its refs ("page:<address>", by any address of the page) or is a source of it.
export const correctedPage = (p: string, now: string) =>
  `(EXISTS (SELECT 1 FROM page_addresses a JOIN entries e ON e.brain_id = a.brain_id AND e.refs @> ARRAY['page:' || a.address]
             WHERE a.page_id = ${p}.id AND e.type = 'correction' AND ${vigentEntry('e', now)})
    OR EXISTS (SELECT 1 FROM page_sources ps JOIN entries e ON e.id = ps.entry_id
                WHERE ps.page_id = ${p}.id AND e.type = 'correction' AND ${vigentEntry('e', now)}))`

// `corrected`: how to ask it of a page; a look at a whole wiki has them gathered already.
export const debateHolds = (d: string, p: string, q: string, corrected: (page: string) => string) =>
  `(${d}.key_name IS NULL OR NOT (${p}.protected OR ${q}.protected OR ${corrected(p)} OR ${corrected(q)}))`
