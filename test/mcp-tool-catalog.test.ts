import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { registerMcpToolCatalog } from '../src/runtime/mcp-tool-catalog.js'

describe('MCP registry endpoint', () => {
  it('requires authentication, accepts only GET and exposes only tool metadata', () => {
    let route!: { auth?: string; handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void }
    const getAll = vi.fn(() => [{name:'mcp__a__b__echo',description:'echo',parameters:{secret:'not for UI'}},{name:'bash',description:'shell'}])
    registerMcpToolCatalog({ get: () => ({getAll}), webServer: { register: registered => { route = registered } } })
    expect(route.auth).toBe('required')
    const res = { writeHead: vi.fn(), end: vi.fn() }
    route.handler({method:'GET'} as IncomingMessage, res as unknown as ServerResponse)
    expect(getAll).not.toHaveBeenCalled()
    expect(res.writeHead).toHaveBeenLastCalledWith(401, expect.objectContaining({'cache-control':'no-store'}))
    route.handler({method:'POST'} as IncomingMessage, res as unknown as ServerResponse, { id: 'peer-1' })
    expect(res.writeHead).toHaveBeenLastCalledWith(405, {allow:'GET'})
    route.handler({method:'GET'} as IncomingMessage, res as unknown as ServerResponse, { id: 'peer-1' })
    expect(JSON.parse(res.end.mock.calls.at(-1)![0])).toEqual([{name:'mcp__a__b__echo',description:'echo'}])
    expect(res.writeHead).toHaveBeenLastCalledWith(200, expect.objectContaining({'cache-control':'no-store'}))
  })
})
