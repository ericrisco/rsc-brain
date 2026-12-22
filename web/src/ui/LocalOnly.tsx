import { T } from '../text.ts'

// F37: invitations from an installation on localhost reach nobody else; say so, and where to read how to move.
export function LocalOnly() {
  return (
    <div class="alert warn local-only">
      <span class="kind">{T.kind.warning}</span>
      <span>
        <strong>{T.people.localOnlyTitle}.</strong> {T.people.localOnly}{' '}
        <a href={T.guides.server} target="_blank" rel="noopener noreferrer">
          {T.people.localOnlyHow}
        </a>
      </span>
    </div>
  )
}
