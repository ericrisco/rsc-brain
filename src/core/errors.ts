// Every refusal says what happened and how to proceed (general constitution P6). The HTTP layer turns
// an AppError into { error: { code, message, howToProceed } } with its status; anything else is a 500
// that reveals nothing.
export type ErrorBody = {
  code: string
  message: string
  howToProceed: string
  current?: unknown
  problems?: unknown
}

export class AppError extends Error {
  readonly status: number
  readonly code: string
  readonly howToProceed: string
  // What the caller needs to recover, when there is something: the current version after a conflict.
  current?: unknown
  // Everything wrong with a request at once, when it is checked as a whole (a wiki proposal).
  problems?: unknown
  // HTTP headers that go with the refusal (Retry-After on a sign-in brake).
  headers?: Record<string, string>
  // Extra fields the caller needs (retryAfter seconds), sent in the error body.
  extra?: Record<string, unknown>
  // Fields sent next to the error, at the top of the answer (retryAfter of maintenance, plan §3.1).
  outer?: Record<string, unknown>
  constructor(status: number, code: string, message: string, howToProceed: string) {
    super(message)
    this.status = status
    this.code = code
    this.howToProceed = howToProceed
  }
  body(): ErrorBody {
    const b: ErrorBody = { code: this.code, message: this.message, howToProceed: this.howToProceed }
    if (this.current !== undefined) b.current = this.current
    if (this.problems !== undefined) b.problems = this.problems
    if (this.extra !== undefined) Object.assign(b, this.extra)
    return b
  }
}

// One answer for "does not exist" and "you are not a member": revealing which would leak that a
// brain exists (constitution P4).
export const brainNotFound = () =>
  new AppError(
    404,
    'brain_not_found',
    'No brain with that address or name is available to you.',
    'Check the address with GET /v1/brains, or ask a curator of that brain to add you.',
  )

// The person is a member of the brain, but the key or connection their agent uses was not given it (e2e Alex B01):
// telling them to ask a curator would send a curator to themselves. Same code, so agents handle it alike.
export const brainNotInKey = (slug: string) =>
  new AppError(
    404,
    'brain_not_found',
    `You are a member of "${slug}", but the key or connection your agent uses does not include it.`,
    'Sign in again (claude mcp login rsc-brain) and tick this brain or «All my brains», or use a token from your profile that includes it.',
  )

export const notFound = (what: string) =>
  new AppError(404, 'not_found', `No ${what} with that id is available to you.`, `Check the ${what} id.`)

export const invalid = (message: string, howToProceed: string) =>
  new AppError(400, 'invalid_request', message, howToProceed)

export const denied = (message: string, howToProceed: string) =>
  new AppError(403, 'forbidden', message, howToProceed)

export const conflict = (code: string, message: string, howToProceed: string) =>
  new AppError(409, code, message, howToProceed)

export const unauthorized = (code: string, message: string, howToProceed: string) =>
  new AppError(401, code, message, howToProceed)
