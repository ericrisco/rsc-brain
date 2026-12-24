// The three roles in a brain, from the least to the most.
export const ROLES = ['reader', 'contributor', 'curator'] as const
export type Role = (typeof ROLES)[number]
