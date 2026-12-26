import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import { expect, it } from 'vitest'
import type { JobId } from '@deepseek-ai/dsh-jobs/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { NodeGatewayClient } from '../src/gateway/node-gateway-client.js'
import type { RemoteEvent } from '../src/gateway/remote-event-protocol.js'
import { approvalFrame, questionFrame } from './helpers/interaction-frames.js'

it('receives actionable mux frames and posts results in the official Typert envelope', async () => {
  const requests: { method: string; payload: unknown }[] = []
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const message = JSON.parse(Buffer.concat(chunks).toString()) as { rpcId: string; method: string; payload: unknown }
      requests.push(message)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'server-response', rpcId: message.rpcId, result: { ok: true, value: null } }))
    })()
  })
  const sockets = new WebSocketServer({ server, path: '/api/remote.mux' })
  let open: unknown
  sockets.on('connection', (socket) => socket.on('message', (data) => {
    const message = JSON.parse(data.toString()) as { type: string; streamId: string }
    if (message.type !== 'open') return
    open = message
    for (const value of [
      { type: 'ready', clientId: 'client-1', host: { home: '/tmp' } },
      approvalFrame(), { ...approvalFrame(), agentId: undefined }, questionFrame(),
      { type: 'cancel', eventId: 'approval-1' },
    ]) socket.send(JSON.stringify({ type: 'item', streamId: message.streamId, value }))
    socket.send(JSON.stringify({ type: 'end', streamId: message.streamId }))
  }))
  const abort = new AbortController()
  const deadline = setTimeout(() => abort.abort(), 5_000)
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const client = new NodeGatewayClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    const frames: RemoteEvent[] = []
    for await (const frame of client.remoteEvents(abort.signal)) frames.push(frame)
    expect(open).toMatchObject({ type: 'open', endpoint: '$events', payload: { args: {} } })
    expect(frames).toEqual([
      { type: 'ready', clientId: 'client-1' }, approvalFrame(), questionFrame(), { type: 'cancel', eventId: 'approval-1' },
    ])
    const answer = { answers: [{ id: 'scope', selected: ['Unit'] }] }
    await client.resolveRemoteEvent('client-1', 'approval-1', { kind: 'result', value: 'allowed-once' })
    await client.resolveRemoteEvent('client-1', 'question-1', { kind: 'result', value: answer })
    expect(requests).toEqual([
      expect.objectContaining({ method: '$events/result', payload: { args: { clientId: 'client-1', eventId: 'approval-1', outcome: { kind: 'result', value: 'allowed-once' } } } }),
      expect.objectContaining({ method: '$events/result', payload: { args: { clientId: 'client-1', eventId: 'question-1', outcome: { kind: 'result', value: answer } } } }),
    ])
  } finally {
    clearTimeout(deadline)
    abort.abort()
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('follows native background-job output and terminal status', async () => {
  const server = createServer()
  const sockets = new WebSocketServer({ server, path: '/api/remote.mux' })
  sockets.on('connection', (socket) => socket.on('message', (data) => {
    const message = JSON.parse(data.toString()) as { type: string; streamId: string; endpoint: string }
    if (message.type !== 'open' || message.endpoint !== 'job/follow') return
    for (const value of [
      { type: 'opened', job: { id: 'bash-1', kind: 'bash', label: 'build', status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } }, from: 0 },
      { type: 'output', chunks: [{ at: 0, text: 'hello\n', channel: 'stdout' }], next: 6 },
      { type: 'status', job: { id: 'bash-1', kind: 'bash', label: 'build', status: 'completed', startedAt: 1, finishedAt: 2, output: { total: 6, earliest: 0 } } },
    ]) socket.send(JSON.stringify({ type: 'item', streamId: message.streamId, value }))
    socket.send(JSON.stringify({ type: 'end', streamId: message.streamId }))
  }))
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const client = new NodeGatewayClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    const frames = []
    for await (const frame of client.jobFollow({ sessionId: 'session-1' as SessionId, jobId: 'bash-1' as JobId }, AbortSignal.timeout(5_000))) frames.push(frame)
    expect(frames).toHaveLength(3)
    expect(frames[1]).toMatchObject({ type: 'output', chunks: [{ text: 'hello\n' }] })
    expect(frames[2]).toMatchObject({ type: 'status', job: { status: 'completed' } })
  } finally {
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('collects streamed session/searchStream batches and calls session/events for history paging', async () => {
  const methods: string[] = []
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const message = JSON.parse(Buffer.concat(chunks).toString()) as { rpcId: string; method: string }
      methods.push(message.method)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'server-response', rpcId: message.rpcId, result: { ok: true, value: { records: [], hasMore: false, cursor: 5 } } }))
    })()
  })
  const sockets = new WebSocketServer({ server, path: '/api/remote.mux' })
  let openedSearch: unknown
  sockets.on('connection', (socket) => socket.on('message', (data) => {
    const message = JSON.parse(data.toString()) as { type: string; streamId: string; endpoint: string; payload: unknown }
    if (message.type !== 'open' || message.endpoint !== 'session/searchStream') return
    openedSearch = message
    for (const value of [
      { type: 'matches', items: [{ sessionId: 's-1', field: 'response', snippet: 'hello world', highlights: [[6, 11]] }] },
      { type: 'matches', items: [{ sessionId: 's-2', field: 'title', snippet: 'world tour', highlights: [[0, 5]] }] },
      { type: 'done', hasMore: false, available: true, complete: true },
    ]) socket.send(JSON.stringify({ type: 'item', streamId: message.streamId, value }))
    socket.send(JSON.stringify({ type: 'end', streamId: message.streamId }))
  }))
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const client = new NodeGatewayClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    const search = await client.sessionSearch({ query: 'world' })
    expect(openedSearch).toMatchObject({ endpoint: 'session/searchStream', payload: { args: { request: { query: 'world', archived: 'include' } } } })
    expect(search).toEqual({
      items: [
        { sessionId: 's-1', field: 'response', snippet: 'hello world', highlights: [[6, 11]] },
        { sessionId: 's-2', field: 'title', snippet: 'world tour', highlights: [[0, 5]] },
      ],
      hasMore: false,
      available: true,
      complete: true,
    })
    const page = await client.sessionPage({ address: { kind: 'session', sessionId: 's-1' as SessionId }, maxMessages: 20 })
    expect(methods).toEqual(['session/events'])
    expect(page).toEqual({ records: [], hasMore: false, cursor: 5 })
  } finally {
    for (const socket of sockets.clients) socket.terminate()
    await new Promise<void>((resolve) => sockets.close(() => resolve()))
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
