// Whether a known debate still holds. What a person marked does. What a key marked does not while either page is a
// person's to judge: protected, or a live correction is about it (corrected.ts; spec rsc-brain-health-for-agents). It is
// worked out when it is read, so however the page came to be one, everybody who asks sees the same.

// `corrected`: how to ask it of a page.
export const debateHolds = (d: string, p: string, q: string, corrected: (page: string) => string) =>
  `(${d}.key_name IS NULL OR NOT (${p}.protected OR ${q}.protected OR ${corrected(p)} OR ${corrected(q)}))`
