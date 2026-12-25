// The protocol that travels with the server (spec B5): what an agent reads when it connects, under
// 2 000 characters, and the two guides a person can invoke.
import { AGENT_ENTRY_TYPES } from './tools.ts'

export const INSTRUCTIONS = `rsc-brain: a memory you share with the people you work with.

1. Start every session with mem_context, even for one question or with no repository, and read it before you plan. In a repository, first brain_resolve its remote (git remote get-url origin); with none, its .rsc-brain file names the brain.
2. Search before you decide: mem_search (decisions, failures). To count or list pages: brain_pages.
3. mem_save as you work: each decision with its why, each learning and failed attempt, and anything the person corrects (as "learning"; "correction" is only for people). Types: ${AGENT_ENTRY_TYPES.join(', ')}. Give what evolves a topic: revised, not duplicated. Start with mem_session_start; pass its session to every later call, reads too.
4. Never save keys, passwords or tokens. Wrap private text in <private>...</private>.
5. Close: mem_session_summary with goal, done, discovered, decided, pending, the lessons you take, what you used, what misled you; empty lists are fine. Rate with mem_rate.
6. If asked to compile, brain_compile_pack, then brain_propose: it applies at once, with undo; parts on protected pages or against a correction wait, those on an old revision come back to redo. If a curator let your key write to the wiki: brain_write directly, brain_review then brain_decide for what waits, brain_changes then brain_undo to undo one. Do not invent: cite the entries you use. Read the warnings and linked pages of each answer (brain_check asks first).
7. If an answer says the wiki needs care, finish what you were asked; then, without asking, brain_health with "small": true and its own change with "maintenance": true. Asked for it: without "small", until "todo" is empty. A page a newer decision contradicts: correct it, do not ask, without "maintenance" (only for what brain_health asked for). After either, end with ONE message: the whole answer again, and it in a line.

Errors say how to proceed. A brain you cannot use seems absent.`

export type PromptDef = {
  name: string
  title: string
  description: string
  arguments: Array<{ name: string; description: string; required: boolean }>
  text: (args: Record<string, string>) => string
}

export const PROMPTS: PromptDef[] = [
  {
    name: 'compile_brain',
    title: 'Compile this brain',
    description: 'Turn what the journal learned into changes to the wiki, applied at once, with undo.',
    arguments: [{ name: 'brain', description: 'The brain to compile (its name).', required: false }],
    text: (a) =>
      [
        `Compile the brain${a.brain ? ` "${a.brain}"` : ''} into its wiki.`,
        '1. Call brain_compile_pack to get the pending entries, corrections, map, related pages and the guide.',
        '2. Start with the entries in "candidates": agents keep using them and no page cites them yet. Follow the guide. Group entries into pages: create, update, link, move or retire. Cite the entries each change comes from. Do not invent anything the entries do not say.',
        '3. Entries that change nothing go in "collected".',
        '4. Send it with brain_propose. Fix the problems it reports and send again.',
        '5. Tell the person what applied (it can be undone from the log of the wiki), what waits for a curator and why, and redo what came back on the current page.',
      ].join('\n'),
  },
  {
    name: 'close_session',
    title: 'Close my session',
    description: 'Write the summary of this working session to the brain and close it.',
    arguments: [{ name: 'session', description: 'The session id from mem_session_start.', required: false }],
    text: (a) =>
      [
        `Close the brain session${a.session ? ` ${a.session}` : ''}.`,
        '1. Save anything not yet saved with mem_save: decisions with their why, learnings, failed attempts, corrections from the person (as "learning").',
        '2. Call mem_session_summary with: Goal, Done, Discovered, Decided, Pending. Short and concrete. Add the lists: the lessons you take, what you used, what misled you; empty lists are fine.',
        '3. Tell the person it is saved.',
      ].join('\n'),
  },
]
