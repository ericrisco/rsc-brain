// A button that cannot be pressed twice while its action runs, and that says why it is off (spec B6
// «Pendiente», «Sin conexión»). It stays focusable when off, so the reason can be found by keyboard.
import type { ComponentChildren, JSX } from 'preact'
import { useId } from 'preact/hooks'

type Props = Omit<JSX.HTMLAttributes<HTMLButtonElement>, 'disabled'> & {
  // danger: what destroys, only inside its confirmation.
  kind?: 'primary' | 'secondary' | 'quiet' | 'danger'
  pending?: boolean
  pendingLabel?: string
  // Why it cannot be used now; shown next to it.
  blocked?: string | null
  type?: 'button' | 'submit'
  // The form it sends, when it sits outside it (the foot of a panel).
  form?: string
  children: ComponentChildren
}

export function Button({
  kind = 'secondary',
  pending,
  pendingLabel,
  blocked,
  type = 'button',
  children,
  onClick,
  ...rest
}: Props) {
  const reasonId = useId()
  const off = Boolean(pending || blocked)
  return (
    <>
      <button
        {...rest}
        type={type}
        class={`button ${kind}`}
        aria-disabled={off ? 'true' : undefined}
        aria-busy={pending ? 'true' : undefined}
        aria-describedby={blocked && !pending ? reasonId : rest['aria-describedby']}
        onClick={(e) => {
          if (off) {
            e.preventDefault()
            // What it waits for (a comment): the keyboard goes there.
            const needs = (e.currentTarget as HTMLElement).dataset.needs
            if (needs && !pending) document.getElementById(needs)?.focus()
            return
          }
          onClick?.(e)
        }}
      >
        {pending && pendingLabel ? pendingLabel : children}
      </button>
      {blocked && !pending ? (
        <span id={reasonId} class="reason">
          {blocked}
        </span>
      ) : null}
    </>
  )
}
