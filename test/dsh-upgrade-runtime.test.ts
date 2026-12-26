import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { SessionPromptRequest } from '../src/gateway/domain-api.js'
import { bootSmokeRuntime } from './helpers/runtime-smoke.js'

describe.runIf(process.env.DSH_RUNTIME_SMOKE === '1')('DSH 0.2.2 official contracts', () => {
  it('installs, toggles and removes a local bundle through the running official plugin manager', async () => {
    const name = 'dsh-vscode-upgrade-fixture'
    let fixture = ''
    let importer = ''
    const runtime = await bootSmokeRuntime('http://127.0.0.1:1', { prepare: async (home, extensionRoot) => {
      importer = join(extensionRoot, 'vendor/plugins/dsh-chat-import-0.27.0.tgz')
      fixture = join(home, 'fixture-bundle')
      await mkdir(fixture)
      await writeFile(join(fixture, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
      await writeFile(join(fixture, 'index.js'), 'export function apply(ctx) { ctx.provide("vscodeUpgradeFixture", true) }\n')
      await writeFile(join(fixture, 'cordis.patch.yml'), `- op: insert\n  value:\n    id: vscode-upgrade-fixture\n    name: ${name}\n`)
    } })
    try {
      const client = runtime.client
      const installed = await client.pluginInstall(fixture, randomUUID())
      expect(installed, JSON.stringify(installed)).toMatchObject({ application: 'applied' })
      expect((await client.pluginListBundles()).some((bundle) => bundle.name === name)).toBe(true)
      expect(await client.pluginSetEnabled(name, false)).toMatchObject({ application: 'applied' })
      expect(await client.pluginSetEnabled(name, true)).toMatchObject({ application: 'applied' })
      const removed = await client.pluginRemove(name)
      expect(removed, JSON.stringify(removed)).toMatchObject({ application: 'applied' })
      expect((await client.pluginListBundles()).some((bundle) => bundle.name === name)).toBe(false)
      const imported = await client.pluginInstall(importer, randomUUID())
      expect(imported, JSON.stringify(imported)).toMatchObject({ application: 'applied' })
      expect((await client.discoverImportSessions({ path: fixture })).sessions).toEqual([])
    } finally { await runtime.close() }
  }, 120_000)

  it('uses Messages, disables extra reporting, restores archives and stages files with official receipts', async () => {
    const bodies: Record<string, unknown>[] = []
    const paths: string[] = []
    let workspace = ''
    let toolCalled = false
    const server = createServer(async (request, response) => {
      paths.push(request.url ?? '')
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
      bodies.push(body)
      const tools = (body.tools ?? []) as { name: string }[]
      const call = tools.length > 0 && !toolCalled
      if (call) toolCalled = true
      else if (tools.length > 0) await writeFile(join(workspace, 'example.txt'), 'after\n')
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
      event('message_start', { message: { id: 'upgrade', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 0 } } })
      if (call) {
        const name = process.platform === 'win32' ? 'pwsh' : 'bash'
        const command = process.platform === 'win32' ? 'Get-Content -LiteralPath example.txt' : 'cat example.txt'
        event('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'read-fixture', name, input: {} } })
        event('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Read the synthetic fixture' }) } })
      } else {
        event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Messages passed.' } })
      }
      event('content_block_stop', { index: 0 })
      event('message_delta', { delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } })
      event('message_stop', {})
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const runtime = await bootSmokeRuntime(`http://127.0.0.1:${(server.address() as AddressInfo).port}/anthropic`, { protocol: 'messages', permissionMode: 'danger-full-access', prepare: async (home) => {
      workspace = join(home, 'workspace')
      await mkdir(workspace)
      await writeFile(join(workspace, 'example.txt'), 'before\n')
      await promisify(execFile)('git', ['init', workspace], { windowsHide: true })
      await promisify(execFile)('git', ['-C', workspace, 'add', 'example.txt'], { windowsHide: true })
      await promisify(execFile)('git', ['-C', workspace, '-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-m', 'fixture'], { windowsHide: true })
    } })
    try {
      const client = runtime.client
      const metadata = await client.modelCapabilities('deepseek-official')
      expect(metadata.find((model) => model.id === 'deepseek-flash')?.context?.contextWindow).toBeGreaterThan(0)
      const catalog = await client.sessionModelCatalog()
      expect(catalog.routableProviders).toContain('deepseek-official')
      await client.ensureLegacyCodePreset()
      // 0.2.0 removes the old preset-copy endpoint; legacy sessions retain
      // their recorded preset, while new sessions use a declared preset.
      const presetRoster = (await client.agentPresetList()).presets
      expect(presetRoster.some((preset) => preset.id === 'chat' && !preset.broken)).toBe(true)
      expect(presetRoster.some((preset) => preset.id === 'minimal' && !preset.broken)).toBe(true)
      expect(presetRoster.some((preset) => preset.id === 'code' && !preset.broken)).toBe(true)
      expect(await client.sessionCreate({ cwd: workspace, agentPreset: 'code' })).toHaveProperty('sessionId')
      const legacy = await client.sessionCreate({ cwd: workspace, agentPreset: 'minimal' })
      expect(legacy.sessionId).toBeDefined()
      const plugins = await client.pluginListPlugins()
      expect(plugins.length).toBeGreaterThan(0)
      expect(Array.isArray(await client.pluginListBundles())).toBe(true)
      const created = await client.sessionCreate({ cwd: workspace, agentPreset: 'minimal' })
      const sessionId = created.sessionId
      expect((await client.workspacePinSession({ sessionId })).pinnedSessionIds).toContain(sessionId)
      expect((await client.workspaceUnpinSession({ sessionId })).pinnedSessionIds).not.toContain(sessionId)
      for await (const frame of client.jobList({ sessionId }, AbortSignal.timeout(5_000))) {
        expect(frame).toMatchObject({ type: 'rows', jobs: [] })
        break
      }
      const archived = await client.workspaceArchiveSession({ sessionId })
      expect(archived.archivedSessionIds).toContain(sessionId)
      const restored = await client.workspaceUnarchiveSession({ sessionId })
      expect(restored.archivedSessionIds).not.toContain(sessionId)
      const file = await client.uploadFile(String(sessionId), { name: 'note.txt', data: Buffer.from('Synthetic upload.').toString('base64') })
      expect(file.receiptId).toEqual(expect.any(String))
      expect(file.file).toBeDefined()
      const seen: string[] = []
      let changesSeq: number | undefined
      let ended = false
      for await (const frame of client.sessionFollow({ address: { kind: 'session', sessionId } }, AbortSignal.timeout(20_000))) {
        if (frame.type === 'snapshot') {
          await client.sessionPrompt({ requestId: randomUUID() as SessionPromptRequest['requestId'], sessionId, mode: 'queue', content: [{ type: 'text', text: 'Say Messages passed.' }, { type: 'file', receiptId: file.receiptId }] })
        } else if (frame.type === 'event') {
          seen.push(JSON.stringify(frame.event))
          if (String(frame.event.type) === 'workspace/changes') changesSeq = frame.event.seq
          if (frame.event.type === 'turn/end') ended = true
          if (ended && changesSeq !== undefined) break
        }
      }
      expect(changesSeq, JSON.stringify({ paths, tools: (bodies[0]?.tools as { name: string }[] | undefined)?.map((tool) => tool.name), events: seen.map((value) => JSON.parse(value) as { type: string; data: unknown }).filter((event) => ['tool/call', 'tool/result', 'turn/end'].includes(event.type)) })).toBeDefined()
      const summary = await client.changesSummary(String(sessionId), changesSeq!)
      const fileIndex = summary?.files.findIndex((entry) => entry.path === 'example.txt')
      expect(fileIndex).toBeGreaterThanOrEqual(0)
      const diff = await client.changesDiff(String(sessionId), changesSeq!, fileIndex!)
      expect(diff).toMatchObject({ kind: 'text', hunks: [{ lines: ['-before', '+after'] }] })
      expect(seen.join('\n')).toContain('Messages passed.')
      expect(paths.some((path) => path.endsWith('/v1/messages'))).toBe(true)
      expect(bodies.length).toBeGreaterThan(0)
      for (const body of bodies) {
        expect(JSON.stringify(body)).not.toContain('dsh_session_log')
        expect(JSON.stringify(body)).not.toContain('dsh_plugin_packages')
        expect(JSON.stringify(body)).not.toContain('smoke-only')
      }
      const unauthenticated = await fetch(new URL('/api/vscode.models?provider=deepseek-official', runtime.url))
      expect(unauthenticated.status).toBe(401)
    } finally {
      await runtime.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 45_000)
})

describe.runIf(process.env.DSH_RUNTIME_SMOKE === '1')('DSH 0.3.0-rc.3 official contracts', () => {
  it('enforces DSH 0.3.0-rc.3 chat preset tool allowlist and built-in Computer Use controls', async () => {
    const requests: Record<string, unknown>[] = []
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      requests.push(JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
      event('message_start', { message: { id: 'rc3', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 0 } } })
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK' } })
      event('content_block_stop', { index: 0 })
      event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
      event('message_stop', {})
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/anthropic`
    const runTurn = async (
      client: Awaited<ReturnType<typeof bootSmokeRuntime>>['client'],
      sessionId: Awaited<ReturnType<Awaited<ReturnType<typeof bootSmokeRuntime>>['client']['sessionCreate']>>['sessionId'],
      marker: string,
    ) => {
      for await (const frame of client.sessionFollow({ address: { kind: 'session', sessionId } }, AbortSignal.timeout(20_000))) {
        if (frame.type === 'snapshot') {
          await client.sessionPrompt({ requestId: randomUUID() as SessionPromptRequest['requestId'], sessionId, mode: 'queue', content: [{ type: 'text', text: marker }] })
        } else if (frame.type === 'event' && frame.event.type === 'turn/end') {
          break
        }
      }
      return requests.find((body) => JSON.stringify(body.messages ?? '').includes(marker))
    }
    const defaultRuntime = await bootSmokeRuntime(baseUrl, { protocol: 'messages' })
    try {
      const chatSession = await defaultRuntime.client.sessionCreate({ cwd: defaultRuntime.home, agentPreset: 'chat' })
      const chatBody = await runTurn(defaultRuntime.client, chatSession.sessionId, 'Check chat preset.')
      expect(chatBody).toBeDefined()
      const chatTools = ((chatBody?.tools ?? []) as { name: string }[]).map((tool) => tool.name)
      for (const name of chatTools) {
        expect(['web_search', 'web_fetch']).toContain(name)
      }
      expect(JSON.stringify(chatBody?.system ?? '')).not.toContain('Current working directory')

      if (process.platform === 'darwin' || process.platform === 'win32') {
        const standardSession = await defaultRuntime.client.sessionCreate({ cwd: defaultRuntime.home, agentPreset: 'standard' })
        const skills = await defaultRuntime.client.skillList({ sessionId: standardSession.sessionId })
        expect(skills.skills.some((skill) => skill.name === 'computer-use')).toBe(true)
        const standardBody = await runTurn(defaultRuntime.client, standardSession.sessionId, 'Check standard preset with CUA.')
        expect(standardBody).toBeDefined()
        const standardTools = ((standardBody?.tools ?? []) as { name: string }[]).map((tool) => tool.name)
        expect(standardTools).toContain('cua_run_code')
      }
    } finally {
      await defaultRuntime.close()
    }

    if (process.platform === 'darwin' || process.platform === 'win32') {
      const disabledRuntime = await bootSmokeRuntime(baseUrl, { protocol: 'messages', computerUse: false })
      try {
        const standardSession = await disabledRuntime.client.sessionCreate({ cwd: disabledRuntime.home, agentPreset: 'standard' })
        const skills = await disabledRuntime.client.skillList({ sessionId: standardSession.sessionId })
        expect(skills.skills.some((skill) => skill.name === 'computer-use')).toBe(false)
        const disabledBody = await runTurn(disabledRuntime.client, standardSession.sessionId, 'Check standard preset without CUA.')
        expect(disabledBody).toBeDefined()
        const standardTools = ((disabledBody?.tools ?? []) as { name: string }[]).map((tool) => tool.name)
        expect(standardTools).not.toContain('cua_run_code')
        expect(standardTools).not.toContain('cua')
      } finally {
        await disabledRuntime.close()
      }
    }
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }, 60_000)
})

describe.runIf(process.env.DSH_RUNTIME_SMOKE === '1')('DSH 0.4.0-alpha.2 official contracts', () => {
  it('supports streamed CJK substring search, session/events paging, and workspace environments', async () => {
    const server = createServer((request, response) => {
      request.resume()
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
      event('message_start', { message: { id: 'alpha2', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 0 } } })
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '已完成工作区环境与中文检索适配。' } })
      event('content_block_stop', { index: 0 })
      event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } })
      event('message_stop', {})
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    let secondaryDir = ''
    const runtime = await bootSmokeRuntime(`http://127.0.0.1:${(server.address() as AddressInfo).port}/anthropic`, {
      protocol: 'messages',
      computerUseSystemInput: false,
      prepare: async (home) => {
        secondaryDir = join(home, 'extra-folder')
        await mkdir(secondaryDir)
      },
    })
    try {
      const { client } = runtime
      const ws = await client.workspaceCreate(runtime.home)
      expect(ws.workspace.defaultEnvironmentId).toEqual(expect.any(String))
      const updatedEnv = await client.workspaceUpdateEnvironment({
        environmentId: ws.workspace.defaultEnvironmentId,
        resources: [{ kind: 'dir', path: runtime.home }, { kind: 'dir', path: secondaryDir }],
      })
      expect(updatedEnv.environment.resources).toHaveLength(2)

      for await (const frame of client.workspaceFollow(AbortSignal.timeout(5_000))) {
        expect(frame.type).toBe('baseline')
        if (frame.type === 'baseline') {
          expect(frame.value.environments.some((env) => env.environmentId === ws.workspace.defaultEnvironmentId)).toBe(true)
        }
        break
      }

      const created = await client.sessionCreate({ workspaceId: ws.workspace.workspaceId, agentPreset: 'chat' })
      let cursor = 0
      for await (const frame of client.sessionFollow({ address: { kind: 'session', sessionId: created.sessionId } }, AbortSignal.timeout(20_000))) {
        if (frame.type === 'snapshot') {
          await client.sessionPrompt({ requestId: randomUUID() as SessionPromptRequest['requestId'], sessionId: created.sessionId, mode: 'queue', content: [{ type: 'text', text: '请验证流式中文搜索。' }] })
        } else if (frame.type === 'event') {
          cursor = Math.max(cursor, frame.event.seq)
          if (frame.event.type === 'turn/end') break
        }
      }
      const page = await client.sessionPage({ address: { kind: 'session', sessionId: created.sessionId }, throughSeq: cursor, maxMessages: 20 })
      expect(page.records.length).toBeGreaterThan(0)
      expect(page.cursor).toBe(cursor)

      const search = await client.sessionSearch({ query: '中文检索' })
      expect(search.available).toBe(true)
      const hit = search.items.find((item) => item.sessionId === created.sessionId)
      expect(hit).toBeDefined()
      expect(hit?.highlights.length).toBeGreaterThan(0)
    } finally {
      await runtime.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 45_000)
})
