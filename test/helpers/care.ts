// What an agent is told of the care of a wiki when it saves something there (spec rsc-brain-health-for-agents, A20): the line,
// or undefined. The same note each time, which is kept once.
import { MODERN } from '../../src/mcp/server.ts'
import type { World } from './world.ts'

export async function careSaving(w: World, key: string, slug: string): Promise<string | undefined> {
  const res = await fetch(`${w.base}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'mcp-protocol-version': MODERN,
      'mcp-method': 'tools/call',
      'mcp-name': 'mem_save',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'mem_save',
        arguments: { brain: slug, type: 'note', title: 'Seen', content: 'I was here.' },
        _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN },
      },
    }),
  })
  const { result } = (await res.json()) as { result?: { isError: boolean; content: { text: string }[] } }
  if (!result || result.isError) return undefined
  return (JSON.parse(result.content[0]?.text ?? '{}') as { care?: string }).care
}
