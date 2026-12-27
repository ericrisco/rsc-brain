// Makes v0.23.0-answers.json: what the real v0.23.0 answers of the brain of v0.23.0-answers.brain.ts. It runs in a tree of that
// version, with a PostgreSQL in RSC_BRAIN_PG_URL:
//   git archive v0.23.0 | tar -x -C <folder>; link node_modules there; copy this file and the other to its test/fixtures/
//   node test/fixtures/v0.23.0-answers.make.ts > v0.23.0-answers.json
import { world } from '../helpers/world.ts'
import { brainOf0230, inOrder } from './v0.23.0-answers.brain.ts'

const w = await world()
try {
  const { answers } = await brainOf0230(w)
  // A line for each answer.
  const lines = Object.entries(inOrder(await answers())).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`)
  process.stdout.write(`{\n${lines.join(',\n')}\n}\n`)
} finally {
  await w.close()
}
