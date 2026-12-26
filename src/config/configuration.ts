import * as vscode from 'vscode'
import {
  AGENT_PRESET_OPTIONS,
  MODEL_OPTIONS,
  REASONING_OPTIONS,
  agentPresetId,
  reasoningEffort,
  type AgentPresetId,
  type ModelId,
  type ReasoningEffort,
} from '../domain/options.js'
import {
  isPermissionPresetId,
  permissionPresetId,
  type PermissionPresetId,
} from '../domain/permissions.js'
import {
  DEEPSEEK_OFFICIAL_PROVIDER,
  providerRoute,
  type CustomProvider,
} from '../domain/provider.js'
import { inspectMcpServers, parseMcpServers, type McpServerConfiguration } from './mcp.js'

export type PermissionMode = PermissionPresetId

/**
 * When an isolated (worktree-backed) session's conversation turn completes,
 * its work is merged back into the base branch and the main checkout.
 * `never` keeps the manual Review / Merge back / Discard triage only.
 */
export type WorktreeAutoMergeMode = 'never' | 'onTurnEnd'

/** Immutable settings used by the bundled official Harness Web runtime. */
export interface HarnessConfiguration {
  /** Official DSH home whose sessions/attachments are shared; runtime profiles stay private. */
  readonly historyHome?: string
  /** The selected model id; custom providers may expose ids outside the official catalog. */
  readonly model: string
  readonly reasoningEffort: ReasoningEffort
  readonly agentPreset: AgentPresetId
  readonly provider: string
  readonly permissionMode: PermissionMode
  /** Whether the built-in DeepSeek web-search provider stays enabled. */
  readonly webSearch: boolean
  /** Native DSH web provider selection. Omitted or `auto` follows the conversation model route with local HTTP fetch. */
  readonly webSearchProvider?: 'auto' | 'messages' | 'search-api'
  /** Whether built-in Computer Use stays enabled on macOS and Windows (defaults to true). */
  readonly computerUse?: boolean
  /** Whether Computer Use may request system keyboard/mouse input on macOS and Windows (defaults to true, with per-session approval). */
  readonly computerUseSystemInput?: boolean
  /** Auto-attach the active editor selection as context when sending. */
  readonly autoAttachSelection: boolean
  /** Whether experimental automatic reasoning effort mode is enabled. */
  readonly experimentalAutoEffort: boolean
  /** Whether an isolated session merges back to the main checkout on turn end. */
  readonly worktreeAutoMerge: WorktreeAutoMergeMode
  /** External MCP servers injected into the generated DSH profile overlay. */
  readonly mcpServers?: readonly McpServerConfiguration[]
  readonly mcpError?: string
}

/** Reads extension settings and reports changes that require a runtime restart. */
export class ConfigurationService implements vscode.Disposable {
  private lastValidMcpServers: readonly McpServerConfiguration[] = []
  private readonly changeEmitter = new vscode.EventEmitter<HarnessConfiguration>()
  private readonly subscription: vscode.Disposable

  readonly onDidChange = this.changeEmitter.event

  constructor() {
    this.subscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (RUNTIME_SETTING_KEYS.some((key) => event.affectsConfiguration(key))) {
        this.changeEmitter.fire(this.get())
      }
    })
  }

  /** Reads the current workspace settings as an immutable harness configuration. */
  get(): HarnessConfiguration {
    const config = vscode.workspace.getConfiguration('deepseekHarness')
    const mcp = this.getMcpConfiguration()

    return {
      historyHome: config.get<string>('historyHome', '').trim(),
      model: configuredModel(config.get<string>('model')),
      reasoningEffort: reasoningEffort(config.get<string>('reasoningEffort')),
      agentPreset: agentPresetId(config.get<string>('agentPreset')),
      provider: nonEmpty(config.get<string>('provider'), 'deepseek-official'),
      permissionMode: permissionMode(config.get<string>('permissionMode')),
      webSearch: config.get<boolean>('webSearch', true),
      webSearchProvider: webSearchProviderMode(config.get<string>('webSearchProvider')),
      computerUse: config.get<boolean>('computerUse', true),
      computerUseSystemInput: config.get<boolean>('computerUseSystemInput', true),
      autoAttachSelection: config.get<boolean>('autoAttachSelection', true),
      experimentalAutoEffort: config.get<boolean>('experimentalAutoEffort', false),
      worktreeAutoMerge: worktreeAutoMergeMode(config.get<string>('worktreeAutoMerge')),
      mcpServers: mcp.error === undefined ? mcp.servers : this.lastValidMcpServers,
      ...(mcp.error === undefined ? {} : { mcpError: mcp.error }),
    }
  }

  /** Persists sidebar selections in the local VS Code user settings file. */
  setModel(value: ModelId): Thenable<void> {
    return this.update('model', value)
  }

  /**
   * Persists any model id (including relay/pi-ai ids outside the bundled
   * catalog) so the default model always matches the provider it belongs to.
   */
  setModelId(value: string): Thenable<void> {
    return this.update('model', value)
  }

  setReasoningEffort(value: ReasoningEffort): Thenable<void> {
    return this.update('reasoningEffort', value)
  }

  setAgentPreset(value: AgentPresetId): Thenable<void> {
    return this.update('agentPreset', value)
  }

  setExperimentalAutoEffort(value: boolean): Thenable<void> {
    return vscode.workspace.getConfiguration('deepseekHarness')
      .update('experimentalAutoEffort', value, vscode.ConfigurationTarget.Global)
  }

  setMcpServers(value: string): Thenable<void> {
    parseMcpServers(value)
    return vscode.workspace.getConfiguration('deepseekHarness')
      .update('mcpServers', value, vscode.ConfigurationTarget.Global)
  }

  getMcpConfiguration(): ReturnType<typeof inspectMcpServers> & { raw: string } {
    const raw = vscode.workspace.getConfiguration('deepseekHarness').get<string>('mcpServers', '[]')
    const parsed = inspectMcpServers(raw)
    if (parsed.error === undefined) this.lastValidMcpServers = parsed.servers
    return { raw, ...parsed }
  }

  setPermissionMode(value: PermissionMode): Thenable<void> {
    return this.update('permissionMode', value)
  }

  setProvider(value: string): Thenable<void> {
    return this.update('provider', value)
  }

  async setProviderIfConfigured(value: string): Promise<void> {
    // The Gateway has already resolved this provider/model pair before this
    // persistence hook runs. DSH's live provider directory is the authority;
    // the legacy VS Code providers array is intentionally not consulted.
    if (value.trim() !== '' && this.get().provider !== value) await this.setProvider(value)
  }

  /** Reads the pre-control-plane provider array for one-time migration only. */
  getLegacyProviders(): CustomProvider[] {
    const raw = vscode.workspace.getConfiguration('deepseekHarness').get<unknown>('providers')
    if (!Array.isArray(raw)) return []
    const providers: CustomProvider[] = []
    const routes = new Set<string>([DEEPSEEK_OFFICIAL_PROVIDER])
    for (const item of raw) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : ''
      const apiKey = typeof record.apiKey === 'string' ? record.apiKey.trim() : ''
      if (name === '' || baseUrl === '' || apiKey === '') continue
      const route = providerRoute(name)
      if (routes.has(route)) continue
      routes.add(route)
      providers.push({ name, baseUrl, apiKey })
    }
    return providers
  }

  /** Reads the pre-control-plane DeepSeek endpoint override for migration. */
  getLegacyBaseUrl(): string | undefined {
    const value = vscode.workspace.getConfiguration('deepseekHarness').get<string>('baseUrl', '').trim()
    return value === '' ? undefined : value
  }

  clearLegacyProviders(): Thenable<void> {
    return vscode.workspace.getConfiguration('deepseekHarness')
      .update('providers', undefined, vscode.ConfigurationTarget.Global)
  }

  clearLegacyBaseUrl(): Thenable<void> {
    return vscode.workspace.getConfiguration('deepseekHarness')
      .update('baseUrl', undefined, vscode.ConfigurationTarget.Global)
  }

  /** Persist a Gateway-owned model only when it is part of this extension's supported defaults. */
  async setModelIfKnown(value: string): Promise<void> {
    if (MODEL_OPTIONS.some((option) => option.id === value)) await this.setModel(value as ModelId)
  }

  async setReasoningEffortIfKnown(value: string): Promise<void> {
    if (REASONING_OPTIONS.some((option) => option.id === value)) {
      await this.setReasoningEffort(value as ReasoningEffort)
    }
  }

  async setAgentPresetIfKnown(value: string): Promise<void> {
    if (AGENT_PRESET_OPTIONS.some((option) => option.id === value)) {
      await this.setAgentPreset(value as AgentPresetId)
    }
  }

  async setPermissionModeIfKnown(value: string): Promise<void> {
    if (isPermissionPresetId(value)) await this.setPermissionMode(value)
  }

  dispose(): void {
    this.subscription.dispose()
    this.changeEmitter.dispose()
  }


  private update(key: string, value: string): Thenable<void> {
    return vscode.workspace.getConfiguration('deepseekHarness')
      .update(key, value, vscode.ConfigurationTarget.Global)
  }
}

const RUNTIME_SETTING_KEYS = [
  'deepseekHarness.historyHome',
  'deepseekHarness.model',
  'deepseekHarness.reasoningEffort',
  'deepseekHarness.agentPreset',
  'deepseekHarness.provider',
  'deepseekHarness.permissionMode',
  'deepseekHarness.webSearch',
  'deepseekHarness.webSearchProvider',
  'deepseekHarness.computerUse',
  'deepseekHarness.computerUseSystemInput',
  'deepseekHarness.autoAttachSelection',
  'deepseekHarness.experimentalAutoEffort',
  'deepseekHarness.mcpServers',
] as const

function nonEmpty(value: string | undefined, fallback: string): string {
  const normalized = value?.trim()
  return normalized === undefined || normalized === '' ? fallback : normalized
}

/** Resolves the configured model id, falling back to the catalog default when unset. */
function configuredModel(value: string | undefined): string {
  const normalized = value?.trim()
  return normalized === undefined || normalized === '' ? MODEL_OPTIONS[0].id : normalized
}

function permissionMode(value: string | undefined): PermissionMode {
  return permissionPresetId(value)
}

export function worktreeAutoMergeMode(value: string | undefined): WorktreeAutoMergeMode {
  // Keep merge-back opt-in: a new user should review an agent's changes before
  // they land in the main checkout. Existing users who explicitly selected
  // `onTurnEnd` keep that choice.
  return value === 'onTurnEnd' ? 'onTurnEnd' : 'never'
}

function webSearchProviderMode(value: string | undefined): 'auto' | 'messages' | 'search-api' {
  if (value === 'messages' || value === 'search-api') return value
  return 'auto'
}
