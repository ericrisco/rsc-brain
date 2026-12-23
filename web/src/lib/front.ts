// The metadata some tools write at the start of a text («---», key: value lines, «---»). Read as markdown it becomes a big
// heading that says «type: lessons title: …» (spec web-decidir-brain-factory, B3), so what shows a text takes it apart.
// The text itself never changes: whoever keeps a copy of it in a file needs it whole.
const LINE = /^(?:[A-Za-z_][\w.-]*:(?:\s.*)?|\s+\S.*|-\s.*|#.*|)$/

export function splitFront(text: string): { front: string | null; body: string } {
  const none = { front: null, body: text }
  const m = /^\uFEFF?\s*---[ \t]*\r?\n/.exec(text)
  if (!m) return none
  const rest = text.slice(m[0].length)
  const end = /(?:^|\r?\n)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(rest)
  if (!end) return none
  const front = rest.slice(0, end.index)
  const lines = front.split(/\r?\n/)
  // A rule, some text and another rule is a text, not metadata: every line reads as «key: value» (or goes on from one).
  if (!lines.some((l) => /^[A-Za-z_][\w.-]*:/.test(l)) || !lines.every((l) => LINE.test(l))) return none
  return { front: front.trim(), body: rest.slice(end.index + end[0].length).replace(/^(?:[ \t]*\r?\n)+/, '') }
}
