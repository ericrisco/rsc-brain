// Every refusal says what happened and how to proceed (general constitution P6). The HTTP layer turns
// an AppError into { error: { code, message, howToProceed } } with its status; anything else is a 500
// that reveals nothing.
export type ErrorBody = {
  code: string
  message: string
  howToProceed: string
  current?: unknown
  problems?: unknown
  // Of a Sleep that is not undone: what stays, and why (wiki/undo-sleep.ts).
  notUndone?: unknown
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

// One answer for "does not exist", "you are not a member" and "your key was not given it": revealing which would
// leak that a brain exists (constitution P4), even to a narrowed key of a member. So the one answer names every way
// out, signing in again first (e2e Alex B01: a member was sent to ask a curator, who was themselves).
const REACH_IT =
  "If you are a member and your agent's key or connection does not include it, sign in again (claude mcp login rsc-brain) and tick it or «All my brains», or use a token from your profile that includes it; otherwise ask a curator of that brain to add you."
export const BRAIN_NOT_FOUND_HOW = `Check the address with GET /v1/brains. ${REACH_IT}`
// An agent has tools, not addresses of the API.
export const BRAIN_NOT_FOUND_HOW_MCP = `Use the address that brain_list gives (the "slug"), not the name. ${REACH_IT}`
export const brainNotFound = () =>
  new AppError(
    404,
    'brain_not_found',
    'No brain with that address or name is available to you.',
    BRAIN_NOT_FOUND_HOW,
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
