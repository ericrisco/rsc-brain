import { factoryRunHref } from '../../lib/activity.ts'
import { T } from '../../text.ts'

// The reference of a session or an event: a link to its Factory run when a service wrote it and there is one,
// else text.
export function Ref({
  value,
  factoryUrl,
  byService,
}: {
  value: string
  factoryUrl: string | null
  byService: boolean | undefined
}) {
  const href = factoryRunHref(factoryUrl, value, byService)
  if (!href) return <span class="mono wrap">{value}</span>
  return (
    <a class="mono wrap" href={href} target="_blank" rel="noopener noreferrer">
      {value}
      <span class="sr-only"> ({T.activity.run})</span>
    </a>
  )
}
