import { registerSessionManagement } from './session-management.js'
import { registerOfficialConnectionCheck } from './official-connection-check.js'
import { registerMcpToolCatalog } from './mcp-tool-catalog.js'
import type { LlmResolvedModelInfo as DshLlmResolvedModelInfo } from '@deepseek-ai/dsh-llm/types'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AgentPresetRegistry, PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type { Loader } from '@deepseek-ai/cordis-plugin-loader'

/** One application entry URL collected from the host webserver's auth providers. */
interface WebEntryUrl {
  readonly label: string
  readonly url: string
  readonly open: boolean
}

interface GatewayIndexRoute {
  readonly kind: 'exact'
  readonly path: string
  readonly auth?: 'required' | 'anonymous' | 'deny'
  handler(req: IncomingMessage, res: ServerResponse, peer?: unknown): void
}

/** Minimal Cordis context used by the extension-owned Gateway runtime plugin. */
interface GatewayPluginContext {
  readonly webServer: {
    readonly port: number
    register(route: GatewayIndexRoute): unknown
  }
  provide(name: 'webRuntime', value: GatewayRuntimeValues): void
  provide(name: 'timer', value: unknown): void
  get(name: string): unknown
  emit?(target: unknown, event: 'webserver/entry-url', baseUrl: string, entries: WebEntryUrl[]): void
  on?(event: 'dispose', listener: () => Promise<void>): unknown
  on?(
    event: 'internal/get',
    listener: (target: { readonly fiber?: { readonly inject?: Record<string, unknown> }; get(name: string): unknown }, name: string, error: Error, next: () => unknown) => unknown,
  ): unknown
}

interface GatewayRuntimeConfig {
  readonly printUrl?: boolean
}

export interface GatewayRuntimeValues {
  readonly lanAddresses: readonly string[]
  readonly trustedHosts: readonly string[]
}

/** Stable Cordis plugin metadata consumed by the DSH profile loader. */
export const name = 'vscode-gateway-runtime'
export const inject = ['webServer']

/** Canonical loopback endpoint used only by the native extension client. */
export function gatewayUrl(port: number): string {
  return `http://127.0.0.1:${String(port)}`
}

/**
 * Provides the bind-dependent value required by dsh-client-connection without
 * mounting dsh-host-frontend-static. Unmatched HTTP routes therefore remain
 * owned by dsh-host-webserver and return 404 instead of serving the DSH SPA.
 *
 * The Connection host fences every /api route behind its signed browser
 * cookie, and the only token-for-cookie exchange ships with the disabled
 * frontend static host. Once the plugin tree has settled we mount that
 * exchange ourselves on GET / and announce the launch-token URL, so the
 * native client can mint the cookie its calls need.
 */
export function apply(ctx: GatewayPluginContext, config: GatewayRuntimeConfig = {}): void {
  ctx.provide('webRuntime', { lanAddresses: [], trustedHosts: [] })
  registerLegacyTimerAlias(ctx)
  if (config.printUrl === false) return

  const announce = (): void => {
    const base = gatewayUrl(ctx.webServer.port)
    const resolveReady = (): string | undefined => {
      if (ctx.get('connection') === undefined) return undefined
      return resolveLaunchUrl(ctx, base)
    }
    const launchUrl = resolveReady()
    if (launchUrl === undefined) {
      // The client-connection and token-auth plugins activate asynchronously,
      // so either service can still be missing right after loader settles.
      // Every /api route sits behind the signed cookie; announcing a token-less
      // URL would make every client call 401 and open a blank session. Wait for it.
      let attempts = 0
      const wait = (): void => {
        const url = resolveReady()
        if (url !== undefined) {
          announceAuthenticated(ctx, url)
          return
        }
        attempts += 1
        if (attempts >= 20) {
          process.stdout.write('dsh gateway-auth-unavailable: connection service never appeared\n')
          return
        }
        setTimeout(wait, 100)
      }
      wait()
      return
    }
    announceAuthenticated(ctx, launchUrl)
  }
  const settled = (ctx.get('loader') as { await(): Promise<unknown> } | undefined)?.await()
  if (settled === undefined) announce()
  else void settled.then(async () => {
    await registerLegacyCodePreset(ctx)
    registerOfficialConnectionCheck(ctx)
    announce()
  }).catch((cause: unknown) => {
    process.stderr.write(`dsh gateway preparation failed: ${cause instanceof Error ? cause.message : String(cause)}\n`)
  })
}

/** Old extension sessions record `code`; declare that alias through the native registry. */
export async function registerLegacyCodePreset(ctx: Pick<GatewayPluginContext, 'get' | 'on'>): Promise<void> {
  const presets = ctx.get('agentPresets') as AgentPresetRegistry | undefined
  const loader = ctx.get('loader') as Loader | undefined
  if (!presets || !loader) return
  // Respect any user-supplied declaration. No session header or profile file is rewritten.
  if ((await presets.list()).some(preset => preset.id === 'code')) return
  const ptc = [...loader.entries()].find(entry => !entry.disabled && entry.options.name === '@deepseek-ai/dsh-agent-preset'
    && (entry.options.config as PresetDefinition | undefined)?.id === 'ptc')
  if (!ptc) return
  const definition = ptc.options.config as PresetDefinition
  const dispose = await presets.register({ ...definition, id: 'code', name: 'PTC (legacy code)', order: 99 })
  ctx.on?.('dispose', dispose)
}

/**
 * DSH 0.4.0 moved the timer service key from `timer` to `std:timer`.
 * Alias `timer` to `std:timer` so existing community plugins declaring
 * `inject: ['timer']` (including the bundled Super Injector) keep activating
 * and calling `ctx.setInterval` / `ctx.timeout` without breaking strict
 * injection checks for plugins that declare neither.
 */
function registerLegacyTimerAlias(ctx: GatewayPluginContext): void {
  const stdTimer = ctx.get('std:timer')
  if (stdTimer === undefined || ctx.get('timer') !== undefined) return
  ctx.provide('timer', stdTimer)
  ctx.on?.('internal/get', (target, prop, _error, next) => {
    if (prop === 'std:timer' && target.fiber?.inject !== undefined && 'timer' in target.fiber.inject && !('std:timer' in target.fiber.inject)) {
      return target.get('std:timer')
    }
    return next()
  })
}

function resolveLaunchUrl(ctx: GatewayPluginContext, base: string): string | undefined {
  const entries: WebEntryUrl[] = []
  try {
    ctx.emit?.(ctx.webServer, 'webserver/entry-url', base, entries)
  } catch (cause) {
    if (!(cause instanceof AggregateError) || entries.length === 0) throw cause
    process.stderr.write(`dsh gateway entry-url listener failed: ${cause.errors.map(String).join('; ')}\n`)
  }
  return entries.find((entry) => entry.open)?.url ?? entries[0]?.url
}

function announceAuthenticated(
  ctx: GatewayPluginContext,
  launchUrl: string,
): void {
  const base = gatewayUrl(ctx.webServer.port)
  registerMcpToolCatalog(ctx)
  registerSessionManagement(ctx)
  // models/catalog omits capabilities. Forward the official LLM service's
  // resolved metadata without inventing a second capability catalog.
  ctx.webServer.register({
    kind: 'exact',
    path: '/api/vscode.models',
    auth: 'required',
    handler: (req, res, peer) => {
      if (peer === undefined) { res.writeHead(401, { 'cache-control': 'no-store' }); res.end(); return }
      const provider = new URL(req.url ?? '/', base).searchParams.get('provider')
      const llm = ctx.get('llm') as {
        listModels(provider: string): Promise<readonly { id: string }[]>
        resolveModelInfo(provider: string, model: string): Promise<DshLlmResolvedModelInfo>
      } | undefined
      if (!provider || !llm) { res.writeHead(400); res.end(); return }
      void llm.listModels(provider).then(async (models) => {
        const resolved = await Promise.allSettled(models.map((model) => llm.resolveModelInfo(provider, model.id)))
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify(resolved.flatMap((result) => {
          if (result.status !== 'fulfilled') return []
          const { id, inputModalities, context, reasoning, defaultMaxTokens } = result.value
          return [{ id, inputModalities, context, reasoning, defaultMaxTokens }]
        })))
      }).catch(() => { res.writeHead(502); res.end() })
    },
  })
  ctx.webServer.register({
    kind: 'exact',
    path: '/',
    auth: 'required',
    handler: (_req, res, peer) => {
      if (peer === undefined) { res.writeHead(401, { 'cache-control': 'no-store' }); res.end(); return }
      res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' })
      res.end('dsh gateway\n')
    },
  })
  process.stdout.write(`dsh gateway: ${launchUrl}\n`)
}
