// e2e Alex round 2: every screen of the web map, in Spanish, holds none of the English the persona found (a note
// the server sends, a log line, a page-history word, «Las 1 …»), and no server message the web could not translate
// (those show as «Detalle del servidor: …»). The fixture's own content (titles, bodies) is English and is not read:
// only these known patterns are.
import { expect, scenario, test } from './fixture.ts'
import { ROWS } from './screens.ts'

const ENGLISH = [
  /Ask your agent/,
  /Declared by the app/,
  /no page yet/,
  /Applied at once/,
  /Written directly by/,
  /\bDirect (create|edit|move|link|unlink|merge|status)\b/,
  /\bBack to revision\b/,
  /\b(Partly )?(Undone|approved):/i,
  // Audit details (round 3, B10).
  /by invitation/,
  /later ones too/,
  /\bbrains?\(s\)|\b1 brains\b|\d brain\b/,
  /\bfrom \d+\.\d+\.\d+\.\d+/,
  /wrong password/,
  /this computer/,
  /\bweb from\b/,
  /\b(curator|contributor|reader) of\b/,
  /\bbrn_[0-9a-f]+/,
  /\b(created|edited|linked|moved) (by|por)\b/,
  /\b(Las|Los) 1 /,
  /The changes of the wiki are for/,
  /Indicaciones del servidor|Detalle del servidor/,
]

for (const r of ROWS)
  test(`in Spanish, no known English: ${r.name}`, async ({ page, context, baseURL }) => {
    await scenario(context, baseURL as string, r.preset ?? 'signed-in')
    await page.addInitScript(() => localStorage.setItem('rscb.locale', 'es'))
    await page.goto(r.path)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('[data-state="loading"]')).toHaveCount(0)
    const text = (await page.locator('body').allInnerTexts()).join('\n')
    const found = ENGLISH.filter((p) => p.test(text)).map((p) => `${p}: ${text.match(p)?.[0]}`)
    expect(found).toEqual([])
  })
