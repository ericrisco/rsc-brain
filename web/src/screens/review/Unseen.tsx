// The lines of a text that its reading does not show, beside it wherever somebody decides on that text (lib/unseen.ts):
// open while they are few, so approving never depends on having thought of looking for them.
import { useMemo } from 'preact/hooks'
import { inSight } from '../../lib/invisible.ts'
import { unseenLines } from '../../lib/unseen.ts'
import { T } from '../../text.ts'

const OPEN = 12

export function Unseen({ text, shown }: { text: string; shown: string }) {
  const { front, inside } = useMemo(() => unseenLines(text, shown), [text, shown])
  const lines = [...front, ...inside]
  // Metadata at the start is common and only told; a line hidden inside the text is not, and asks for a look.
  if (!lines.length) return null
  return (
    <details class={inside.length ? 'unseen warn' : 'unseen'} open={lines.length <= OPEN}>
      <summary>{T.review.unseen(lines.length)}</summary>
      <pre class="code">{inSight(lines.join('\n'))}</pre>
    </details>
  )
}
