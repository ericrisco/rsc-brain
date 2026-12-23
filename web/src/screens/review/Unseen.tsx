// The lines of a text that its reading does not show, beside it wherever somebody decides on that text (lib/unseen.ts):
// open while they are few, so approving never depends on having thought of looking for them.
import { useMemo } from 'preact/hooks'
import { unseenLines } from '../../lib/unseen.ts'
import { T } from '../../text.ts'

const OPEN = 12

export function Unseen({ slug, text, shown }: { slug: string; text: string; shown: string }) {
  const lines = useMemo(() => unseenLines(text, shown, slug), [slug, text, shown])
  // Metadata at the start is common and only told; a line hidden inside the text is not, and asks for a look.
  const inside = useMemo(() => unseenLines(shown, shown, slug).length > 0, [slug, shown])
  if (!lines.length) return null
  return (
    <details class={inside ? 'unseen warn' : 'unseen'} open={lines.length <= OPEN}>
      <summary>{T.review.unseen(lines.length)}</summary>
      <pre class="code">{lines.join('\n')}</pre>
    </details>
  )
}
