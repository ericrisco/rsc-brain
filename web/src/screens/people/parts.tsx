// The pieces the people manager is made of: the mark of a person, how far a role reaches, a brain with a role, the
// choice of a role, and the choice of brains.
import { useId, useState } from 'preact/hooks'
import { type InBrain, initials, ROLES, type Row, toneOf } from '../../lib/people.ts'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'

const P = T.people

export function Avatar({ row, large = false }: { row: Row; large?: boolean }) {
  const size = large ? ' large' : ''
  if (row.kind === 'service')
    return (
      <span class={`avatar service${size}`} aria-hidden="true">
        <Icon name="connect" size={large ? 24 : 18} />
      </span>
    )
  if (row.kind === 'invitation')
    return (
      <span class={`avatar waiting${size}`} aria-hidden="true">
        <Icon name="mail" size={large ? 24 : 18} />
      </span>
    )
  return (
    <span
      class={`avatar tone-${toneOf(row.id)}${size}${row.state === 'removed' ? ' off' : ''}`}
      aria-hidden="true"
    >
      {initials(row.name)}
    </span>
  )
}

// One, two or three bars: reads, writes, decides. Always beside the word.
export function Reach({ role }: { role: string }) {
  const n = ROLES.indexOf(role as (typeof ROLES)[number]) + 1
  return (
    <span class="reach" data-n={n} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

export function BrainChip({ b }: { b: InBrain }) {
  // With little room a long word is cut to be seen, and whole to be heard, under the pointer and with the keyboard.
  const short = P.rolesShort[b.role]
  return (
    <span class={`brain-chip${short ? ' cut' : ''}`}>
      <Reach role={b.role} />
      <span class="brain-chip-name">{b.name}</span>
      <span class="brain-chip-role">{P.roles[b.role] ?? b.role}</span>
      {short ? (
        <span class="brain-chip-short" aria-hidden="true">
          {short}
        </span>
      ) : null}
    </span>
  )
}

export function StateMark({ row }: { row: Row }) {
  if (row.state === 'invited') return <span class="tag live">{P.mark(row.state)}</span>
  if (row.state === 'expired') return <span class="tag bad">{P.mark(row.state)}</span>
  if (row.state === 'removed') return <span class="tag">{P.mark(row.state)}</span>
  return <span class="state-active">{P.mark(row.state)}</span>
}

// The three roles side by side, the one in force pressed. `why`: the reason one cannot be given; it stays reachable, so
// the reason can be read.
export function RolePicker({
  label,
  value,
  onPick,
  why,
  busy = false,
}: {
  label: string
  value: string
  onPick: (role: string) => void
  why?: (role: string) => string | null
  busy?: boolean
}) {
  const id = useId()
  const reasons = [...new Set(ROLES.map((r) => why?.(r)).filter((x): x is string => Boolean(x)))]
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out in the row of its brain */}
      <div class="role-picker" role="group" aria-label={label} aria-busy={busy ? 'true' : undefined}>
        {ROLES.map((r) => {
          const no = why?.(r) ?? null
          return (
            <button
              key={r}
              type="button"
              aria-pressed={value === r ? 'true' : 'false'}
              aria-disabled={no || busy ? 'true' : undefined}
              aria-describedby={no ? `${id}-${reasons.indexOf(no)}` : undefined}
              onClick={() => {
                if (!no && !busy && value !== r) onPick(r)
              }}
            >
              <Reach role={r} />
              {P.roleNames[r]}
            </button>
          )
        })}
      </div>
      {reasons.map((x, i) => (
        <p key={x} class="meta role-why" id={`${id}-${i}`}>
          {x}
        </p>
      ))}
    </>
  )
}

export type Chosen = Record<string, string>

// With this many brains, a box to find one.
const MANY = 7

// Brains to tick, each with its role once ticked. A ticked one stays in view whatever is searched.
export function BrainPicker({
  brains,
  chosen,
  onChange,
  service = false,
}: {
  brains: ReadonlyArray<{ slug: string; name: string }>
  chosen: Chosen
  onChange: (c: Chosen) => void
  service?: boolean
}) {
  const id = useId()
  const [q, setQ] = useState('')
  const find = q.trim().toLowerCase()
  const shown = brains.filter(
    (b) => Object.hasOwn(chosen, b.slug) || !find || b.name.toLowerCase().includes(find),
  )
  return (
    <div class="brain-picker">
      {brains.length > MANY ? (
        <input
          type="search"
          aria-label={P.findBrain}
          placeholder={P.findBrain}
          value={q}
          onInput={(e) => setQ(e.currentTarget.value)}
        />
      ) : null}
      <ul>
        {shown.map((b) => {
          const on = Object.hasOwn(chosen, b.slug)
          return (
            <li key={b.slug} data-on={on ? '' : undefined}>
              <label class="check">
                <input
                  type="checkbox"
                  id={`${id}-${b.slug}`}
                  checked={on}
                  onChange={(e) => {
                    const next = { ...chosen }
                    if (e.currentTarget.checked) next[b.slug] = 'contributor'
                    else delete next[b.slug]
                    onChange(next)
                  }}
                />
                <span>{b.name}</span>
              </label>
              {on ? (
                <RolePicker
                  label={P.roleIn(b.name)}
                  value={chosen[b.slug] ?? 'contributor'}
                  onPick={(r) => onChange({ ...chosen, [b.slug]: r })}
                  {...(service ? { why: (r: string) => (r === 'curator' ? P.why.service : null) } : {})}
                />
              ) : null}
            </li>
          )
        })}
      </ul>
      {shown.length === 0 ? <p class="muted">{P.noBrainFound}</p> : null}
    </div>
  )
}
