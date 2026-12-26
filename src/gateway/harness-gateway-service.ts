import { sessionProjectFolder } from '../domain/session-project.js'
import { SessionLocationService } from '../editor/session-location-service.js'
import type { SessionManagementView, SessionExecutionStatus } from '../domain/session-management.js'
import type { LlmResolvedModelInfo as DshLlmResolvedModelInfo } from '@deepseek-ai/dsh-llm/types'
import type { ModelSelection as DshModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionAddress as DshSessionAddress } from './gateway-wire.js'
import type { SessionRequestId as DshSessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type { JobId as DshJobId } from '@deepseek-ai/dsh-jobs/types'
import * as vscode from 'vscode'
import { WorkspaceChangesCache } from './workspace-changes-cache.js'
import { inboxQueue } from './inbox-projection.js'
import type {
  ControlFrame,
  FollowFrame,
  HistoryEntry,
  JobView,
  MessageId,
  QueuedInboxItem,
  SessionId,
  SessionModels,
  SessionSummary,
  SkillEntry,
  SubagentAddress,
  SubagentListEntry,
} from './gateway-wire.js'
import type { PromptContentPart } from './gateway-wire.js'
import type { AgentPresetRow as AgentPresetEntry } from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { ConfigurationService } from '../config/configuration.js'
import { localizedPresetDisplay } from '../domain/agent-preset-display.js'
import { projectionContextPressure } from '../domain/context-pressure.js'
import { isPermissionPresetId, type PermissionPresetId } from '../domain/permissions.js'
import { isProviderRouteInUse } from '../domain/provider.js'
import type { PromptAttachment } from '../domain/prompt-context.js'
import { agentPresetTransition, type PromptConfiguration } from '../domain/prompt-configuration.js'
import { projectSessionChanges } from '../domain/session-changes.js'
import { projectTurnChanges } from '../domain/turn-changes.js'
import { isAutoEffort, resolveEffortIntent, type AutoEffortSignals, type EffortIntent, type PromptEffortSignals } from '../domain/session-effort.js'
import { pickAutoModel, type ModelProfileInput } from '../domain/model-profile.js'
import { setTags } from '../domain/session-meta.js'
import { projectSessionStats, projectionSessionStats, type SessionStatsView } from '../domain/session-stats.js'
import { sameWorkspacePath } from '../domain/workspace-scope.js'
import type { WorktreeService } from '../editor/worktree-service.js'
import {
  mergeLiveConversationProjection,
  type ConversationProjection,
} from '../domain/conversation-projection.js'
import {
  projectConversation,
  projectionCommands,
  projectionGoal,
  projectionPermissions,
  projectionPlan,
  projectionSchedules,
  projectionTitle,
  projectionTokenUsage,
  sessionListItem,
  type CommandEntry,
  type HarnessWorkbenchState,
  type SessionListItem,
} from '../domain/workbench-state.js'
import type { HarnessHostRuntime } from '../runtime/web-runtime.js'
import type { ConnectionSettingsService } from '../services/connection-settings-service.js'
import { archiveActivityLines } from './archive-activity.js'
import { ArchiveState } from './archive-state.js'
import { AssistantStreamState, presentationHistory } from './assistant-stream-state.js'
import {
  attachmentPart,
  errorMessage,
  localizedWorkbenchLabels,
  mergeHistory,
  queuedPromptView,
  recordValue,
  subagentView,
} from './gateway-helpers.js'
import { DshRemoteError, NodeGatewayClient } from './node-gateway-client.js'
import { PendingConfigurationQueue, type PendingConfigEntry } from './pending-queue.js'
import { PendingInteractions, type PendingInteraction } from './pending-interactions.js'
import type { RemoteEventOutcome, RemoteWaterfallEvent } from './remote-event-protocol.js'
import { SessionMetaStore } from './session-meta-store.js'
import { TurnCompletionTracker } from './turn-completion-tracker.js'
import type { CompletionNotice } from '../domain/turn-completion.js'
import { subagentCatalogRows } from './subagent-catalog.js'
import type { SubagentCatalogEntry } from '@deepseek-ai/dsh-subagent/client'
import { JobOutputObserver, pauseJobStream } from './job-output-observer.js'
import { LAST_SESSION_STATE_KEY } from '../domain/session-selection.js'

/**
 * Application service for the native VS Code workbench. It owns Gateway
 * connectivity and durable session state; neither the webview nor the runtime
 * launcher contains Harness business logic.
 */
export class HarnessGatewayService implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>()
  private readonly completionEmitter = new vscode.EventEmitter<CompletionNotice>()
  private readonly completions = new TurnCompletionTracker()
  private readonly runtimeSubscription: vscode.Disposable
  private client: NodeGatewayClient | undefined
  private streamAbort: AbortController | undefined
  private followAbort: AbortController | undefined
  private jobsAbort: AbortController | undefined
  private searchAbort: AbortController | undefined
  private readonly jobOutput = new JobOutputObserver(() => this.fireChange())
  /** Per-session follow cursor (the snapshot `cursor` handed to session/events). */
  private readonly followCursor = new Map<string, number>()
  private readonly assistantStream = new AssistantStreamState()
  private readonly interactions = new PendingInteractions()
  /** Latest archived-session snapshot from `workspace/follow`, if seen. */
  private archivedFromHost: readonly string[] | undefined
  /** Native DSH workspace pin set (most recently pinned first). */
  private pinnedFromHost: readonly string[] = []
  /** Native Workspace manual session order for the active project. */
  private workspaceSessionOrder: readonly string[] = []
  private workspaceOrderOwner: string | undefined
  private legacyPinMigrationStarted = false
  /** Setters waiting for the current follow snapshot (keyed by session id). */
  private readonly followSnapshotWaiters = new Map<string, (value: void) => void>()
  private summaries = new Map<string, SessionSummary>()
  private entries: HistoryEntry[] = []
  /** Cached transcript projection; job/queue/status updates do not rebuild history. */
  private historyProjectionDirty = true
  /** Live assistant-stream frames only; durable history stays cached. */
  private streamProjectionDirty = false
  private projectedConversationCache: ConversationProjection | undefined
  /** Durable-only projection reused while the assistant stream is growing. */
  private durableProjectionCache: ConversationProjection | undefined
  private durableProjectionKey: { length: number; lastSeq: number } | undefined
  /** Last log tail scanned for workspace/changes summaries. */
  private officialScan: { sessionId: string; length: number; lastSeq: number } | undefined
  /** Derived change cards and stats. Reused until the log or native summaries change. */
  private logViewCache: {
    sessionId: string | undefined
    changesRevision: number
    changes: ReturnType<typeof projectSessionChanges>
    turnChanges: ReturnType<typeof projectTurnChanges>
    stats: SessionStatsView
  } | undefined
  /** Model picker rows. Reused until the catalog object or metadata revision changes. */
  private modelCatalogCache: { models: SessionModels; revision: number; value: NonNullable<HarnessWorkbenchState['active']>['models'] } | undefined
  private hasMore = false
  private activeSessionId: string | undefined
  private readonly officialChanges = new WorkspaceChangesCache(
    () => this.fireChange(),
    cause => this.output.appendLine(`[gateway] Change summary unavailable: ${errorMessage(cause)}`),
  )
  private readonly sessionLocations = new SessionLocationService(() => this.fireChange())
  private readonly execution = new Map<string, { status: SessionExecutionStatus; error?: string }>()
  private readonly effectiveCwds = new Map<string, string>()
  private readonly projectCwds = new Map<string, string>()
  private readonly observedTitles = new Map<string, { title: string; asOfSeq: number; logBacked: boolean }>()
  private readonly interruptedExecution = new Set<string>()
  private previewRevision = 0
  private previewLoadedAt = 0
  private modelMetadataRevision = 0
  private readonly modelMetadata = new Map<string, DshLlmResolvedModelInfo>()
  private models: SessionModels | undefined
  private presets: readonly AgentPresetEntry[] = []
  private skills: readonly SkillEntry[] = []
  private jobs: readonly JobView[] = []
  private queue: readonly QueuedInboxItem[] = []
  private subagentCount = 0
  private subagents: readonly SubagentListEntry[] = []
  private subagentAddress: SubagentAddress | undefined
  private projections: Record<string, unknown> = {}
  private readonly labels = localizedWorkbenchLabels()
  private commands: readonly CommandEntry[] = projectionCommands(undefined, this.labels)
  private startTask: Promise<void> | undefined
  private phase: HarnessWorkbenchState['phase'] = 'idle'
  private error: string | undefined
  private publishScheduled = false
  private selectionGeneration = 0
  /** FIFO of deferred prompt configurations, one slot per busy-phase prompt. */
  private readonly pendingQueue: PendingConfigurationQueue
  /** Locally-owned per-session state (effort intents, meta, turn cards). */
  private readonly metaStore: SessionMetaStore
  /** The archived-session set plus its restore overlay. */
  private readonly archives: ArchiveState
  /** Serializes profile mutations with prompt admission and other restarts. */
  private runtimeMutationTask: Promise<void> | undefined
  /**
   * In-flight session creations, keyed by agent preset ('' = default). A new
   * conversation must never run two concurrent createSession() flows — see
   * createSession() — so a click storm coalesces onto the first promise.
   */
  private readonly creatingSessions = new Map<string, Promise<string>>()

  readonly onDidChange = this.changeEmitter.event
  readonly onDidCompleteTurn = this.completionEmitter.event

  constructor(
    private readonly runtime: HarnessHostRuntime,
    private readonly configuration: ConfigurationService,
    private readonly connectionSettings: ConnectionSettingsService,
    private readonly output: vscode.OutputChannel,
    private readonly globalState: vscode.Memento,
    private readonly worktrees: WorktreeService,
  ) {
    this.pendingQueue = new PendingConfigurationQueue({
      isRunning: (sessionId) => this.summaries.get(sessionId)?.running === true,
      apply: async (configuration, signals) => { await this.applyPromptConfiguration(configuration, signals) },
      onApplyFailure: (message) => this.output.appendLine(vscode.l10n.t('[gateway] Failed to apply a queued configuration: {0}', message)),
    })
    this.metaStore = new SessionMetaStore(this.globalState, this.output)
    this.archives = new ArchiveState({
      globalState: this.globalState,
      output: this.output,
      listArchived: async () => [...(this.archivedFromHost ?? [])],
      archiveSession: async (sessionId, stopActivity) => {
        const result = await this.requireClient().workspaceArchiveSession({
          sessionId: sessionId as SessionId,
          ...(stopActivity ? { stopActivity: true } : {}),
        })
        return this.archivedFromHost = result.archivedSessionIds.map(String)
      },
      unarchiveSession: async (sessionId) => {
        const result = await this.requireClient().workspaceUnarchiveSession({ sessionId: sessionId as SessionId })
        return this.archivedFromHost = result.archivedSessionIds.map(String)
      },
      openSession: (sessionId) => this.openSession(sessionId),
      createSession: async () => this.createSession(),
      visibleSummaries: () => this.visibleSummaries(),
      activeSessionId: () => this.activeSessionId,
      isArchived: (sessionId) => this.archives.isArchived(sessionId),
      fireChange: () => this.fireChange(),
    })
    this.runtimeSubscription = runtime.onDidChangeState((state) => {
      if (state.phase === 'error') {
        this.phase = 'error'
        this.error = state.error
        this.fireChange()
      }
    })
  }

  /** Starts the Gateway only when it is not already connected. */
  async ensureStarted(): Promise<void> {
    if (this.phase === 'connected' && this.client !== undefined) return
    await this.start()
    if (this.phase !== 'connected' || this.client === undefined) {
      throw new Error(this.error ?? vscode.l10n.t('Harness Gateway is not connected.'))
    }
  }

  async start(): Promise<void> {
    if (this.startTask !== undefined) {
      await this.startTask
      return
    }
    if (this.phase === 'connected' && this.client !== undefined) return
    const task = this.runStart()
    this.startTask = task
    try {
      await task
    } finally {
      if (this.startTask === task) this.startTask = undefined
    }
  }

  private async runStart(): Promise<void> {
    this.phase = 'starting'
    this.error = undefined
    this.fireChange()
    try {
      await this.runStartBaseline()
      this.phase = 'connected'
    } catch (cause) {
      this.phase = 'error'
      this.error = errorMessage(cause)
      this.output.appendLine(`[gateway] ${this.error}`)
    }
    this.fireChange()
  }

  /** Construction seam so start-flow tests can substitute a stub client. */
  protected createGatewayClient(url: string): NodeGatewayClient {
    return new NodeGatewayClient(url)
  }

  private async runStartBaseline(): Promise<void> {
    try {
      // Process boot has its own (longer) start timeout in the runtime: a
      // slow first boot after an extension update must not consume the
      // baseline budget below.
      const url = await this.runtime.start()
      this.client = this.createGatewayClient(url)
      // Baseline watchdog: the gateway process is up, but one of the
      // post-boot RPCs (probe, provider/settings/models describe, session
      // list) may still hang forever — e.g. a misconfigured custom provider
      // whose settings namespace refuses to answer. Without a deadline the
      // workbench would sit on the "Starting Harness" screen indefinitely.
      // The race lives INSIDE this try so expiry tears the runtime down
      // instead of leaking the half-started gateway process.
      const watchdog = new Promise<never>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(vscode.l10n.t(
            'The bundled Harness runtime started but the Gateway baseline did not settle within {0}s. Check the output logs and your provider configuration. Another running `dsh web` instance can lock the profile and block this gateway — exit it and retry.',
            String(START_BASELINE_TIMEOUT_S),
          )))
        }, START_BASELINE_TIMEOUT_S * 1_000)
        timer.unref?.()
      })
      await Promise.race([this.settleBaseline(), watchdog])
    } catch (cause) {
      // A failed baseline must still tear down the half-started runtime so a
      // retry starts from a clean slate. Disconnect first: the orphaned
      // settleBaseline promise keeps running inside the race, and its client/
      // streams must not survive into the next start().
      this.phase = 'error'
      this.error = errorMessage(cause)
      this.output.appendLine(`[gateway] ${this.error}`)
      this.disconnect()
      await this.runtime.stop().catch(() => undefined)
      throw cause
    }
  }

  private async settleBaseline(): Promise<void> {
    const client = this.requireClient()
    this.output.appendLine('[baseline] probe…')
    await client.probe()
    this.output.appendLine('[baseline] probe ok, connect…')
    await this.connectionSettings.connect(client)
    this.output.appendLine('[baseline] connect ok, streams…')
    this.startEventStreams()
    // The VSCode Memento can be rebuilt empty (state.vscdb), which wipes the
    // worktree registry. Recover records from disk mirrors BEFORE the first
    // session list is rendered: an isolated session's recorded cwd is its
    // worktree path, and scoping maps it back to the repo root through this
    // registry. Refreshing the list first would filter every isolated session
    // out (cwd ≠ workspace folder) and greet the user with an empty history.
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath)
    this.output.appendLine('[baseline] recover worktrees…')
    await this.worktrees.recover(workspaceRoots)
    this.output.appendLine('[baseline] recover ok, refresh lists…')
    await this.requireClient().ensureLegacyCodePreset()
    await Promise.all([this.refreshSessionList(), this.archives.refresh(), this.refreshPresets()])
    this.output.appendLine('[baseline] lists ok, sweep…')
    // Sweep worktrees whose session no longer exists (crash between worktree
    // add and session create, or a session removed out-of-band).
    // Viewing shared history never cleans up Git worktrees automatically.
    // Resume the user's last open session first; only fall back to the most
    // recent history entry, and only create a blank session when no history
    // exists at all. A reload/reinstall must never silently open a different
    // conversation than the one the user was working in.
    const requested = this.activeSessionId
      ?? this.globalState.get<string>(LAST_SESSION_STATE_KEY)
    const next = requested !== undefined && this.summaries.has(requested) && !this.archives.isArchived(requested)
      ? requested
      : this.visibleSummaries()[0]?.sessionId
    if (next !== undefined) {
      try {
        this.output.appendLine(`[baseline] open session ${next}…`)
        await this.openSession(String(next))
        this.output.appendLine(`[baseline] session ${next} opened`)
      } catch (cause) {
        // One damaged or legacy transcript must not take down the Gateway.
        // The user can still create a new session and inspect the log.
        this.output.appendLine(vscode.l10n.t('[gateway] Failed to load recent sessions: {0}', errorMessage(cause)))
      }
    } else if (this.currentWorkspaceCwds().length === 1) {
      // No session to resume: open a fresh blank one so the model and
      // permission selectors are usable before the first message is sent.
      // Blank sessions are archivable and never pollute the history.
      try {
        await this.createSession()
      } catch (cause) {
        this.output.appendLine(vscode.l10n.t('[gateway] Failed to open a fresh session: {0}', errorMessage(cause)))
      }
    }
    // Never-written blank drafts leftover from crashes/reinstalls are not
    // history: archive every one of them so the history list starts clean.
    // This runs AFTER the resume above and SKIPS the resumed session: archiving
    // an active/selected session triggers the leave-archived-selection path
    // (openSession) which races the resume and times the baseline out.
    // Guarded to real projects: a fresh project with no history (or no
    // workspace folder at all) has nothing to sweep, and archiving in that
    // state only risks the leave-archived-selection cascade.
    const hasRealHistory = [...this.summaries.values()].some((summary) => !summary.blank
      && this.inCurrentWorkspace(summary))
    if (hasRealHistory && !this.runtime.sharedHistory) {
      for (const summary of [...this.summaries.values()]) {
        if (!summary.blank) continue
        if (String(summary.sessionId) === this.activeSessionId) continue
        await this.archives.archive(String(summary.sessionId), (id) => this.summaries.has(id))
          .catch((cause: unknown) => {
            this.output.appendLine(vscode.l10n.t('[gateway] Failed to archive a leftover blank draft session: {0}', errorMessage(cause)))
          })
      }
    }
  }

  async restart(): Promise<void> {
    this.disconnect()
    await this.runtime.restart()
    await this.start()
  }

  /** Stops the Host around profile mutations, then reconnects even on failure. */
  async mutateRuntime<T>(mutation: () => Promise<T>, beforeStop?: () => void): Promise<T> {
    // Reserve the gate before the first await when idle, so a concurrent
    // prompt cannot sneak in between the idle check and disconnect().
    while (this.runtimeMutationTask !== undefined) await this.runtimeMutationTask
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    this.runtimeMutationTask = gate
    let stopped = false
    try {
      await this.waitForRuntimeIdle()
      beforeStop?.()
      stopped = true
      for (const [id, state] of this.execution) if (state.status === 'ready') this.interruptedExecution.add(id)
      this.disconnect()
      await this.runtime.stop()
      return await mutation()
    } finally {
      try {
        if (stopped) await this.start()
      } finally {
        release()
        if (this.runtimeMutationTask === gate) this.runtimeMutationTask = undefined
        this.interruptedExecution.clear()
      }
    }
  }

  /** Waits until no foreground/background turn can be interrupted by a mutation. */
  private async waitForRuntimeIdle(): Promise<void> {
    for (;;) {
      const running = [...this.summaries.values()].some((summary) => summary.running === true)
      const admitted = this.activeSessionId !== undefined && this.pendingQueue.isBusy(this.activeSessionId)
      if (!running && !admitted) return
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
    }
  }

  /** Projects the current runtime state into the workbench DTO the UI renders. */
  async snapshot(): Promise<HarnessWorkbenchState> {
    const hasApiKey = this.connectionSettings.hasConfiguredProvider()
    // The webview owns the current-project / all-projects filter so switching
    // scope never needs a Gateway round-trip. Every row still carries its
    // project identity for labels and the current-project grouping.
    const ordered = this.orderedSummaries()
    const partitioned = this.archives.partition(ordered.map((summary) => {
      const item = this.sessionListItemWithIsolation(summary)
      const id = String(summary.sessionId)
      const meta = this.metaStore.metaFor(id)
      const pinned = this.pinnedFromHost.includes(id)
      const tags = meta?.tags
      return !pinned && (tags === undefined || tags.length === 0)
        ? item
        : { ...item, meta: { ...(pinned ? { pinned: true } : {}), ...(tags === undefined || tags.length === 0 ? {} : { tags }) } }
    }))

    const activeSummary = this.activeSessionId === undefined ? undefined : this.summaries.get(this.activeSessionId)
    const activePreset = this.sessionPreset(activeSummary)
    const subagents = this.currentSubagentRows()
    const historyDirty = this.historyProjectionDirty || this.projectedConversationCache === undefined
    const projected = this.projectActiveConversation(historyDirty)
    const permissions = projectionPermissions(this.projections.permissions)
    const plan = projectionPlan(this.projections.plan)
    const goal = projectionGoal(this.projections.goal)
    const tokenUsage = projectionTokenUsage(this.projections.tokenUsage)
    const currentProvider = this.models?.current?.provider ?? this.configuration.get().provider
    const currentModel = this.models?.current?.model ?? this.configuration.get().model
    const rawContextPressure = projectionContextPressure(this.projections.contextPressure)
    const modelContextWindow = this.resolvedContextWindow(currentProvider, currentModel)
    const effectiveContextWindow = rawContextPressure?.contextWindow ?? modelContextWindow
    const contextPressure = rawContextPressure === undefined || effectiveContextWindow === undefined
      ? undefined
      : { ...rawContextPressure, contextWindow: effectiveContextWindow }
    const { changes, turnChanges, stats } = this.logViews(projected.messages, historyDirty)
    const effortIntent = activeSummary === undefined ? undefined : this.metaStore.effortIntentFor(String(activeSummary.sessionId))
    const active = activeSummary === undefined ? undefined : {
      ...this.sessionListItemWithIsolation(activeSummary),
      id: String(activeSummary.sessionId),
      title: this.sessionTitle(String(activeSummary.sessionId)),
      running: activeSummary.running,
      blank: activeSummary.blank,
      presetSelectable: this.presetSelectable(activeSummary),
      ...(activePreset === undefined ? {} : { agentPreset: activePreset }),
      hasMore: this.hasMore,
      ...(this.models === undefined ? {} : { model: this.models.current }),
      models: this.modelCatalog(),
      messages: projected.messages,
      todos: projected.todos,
      ...(projected.retry === undefined ? {} : { retry: projected.retry }),
      ...(projected.turnActivity === undefined ? {} : { turnActivity: projected.turnActivity }),
      skills: this.skills,
      jobs: this.jobs.map(job => ({ ...job, ...this.jobOutput.viewFor(this.activeSessionId ?? '', String(job.id)) })),
      schedules: projectionSchedules(this.projections.schedule),
      queue: this.queue.map(queuedPromptView),
      ...this.interactions.forSession(this.activeSessionId),
      subagentCount: subagents.length,
      subagents: subagents.map(subagentView),
      ...(this.subagentAddress === undefined ? {} : {
        parentSessionId: String(this.subagentAddress.parentSessionId),
        subagentMode: this.subagentAddress.mode,
      }),
      ...(permissions === undefined ? {} : { permissions }),
      commands: this.commands,
      ...(plan === undefined ? {} : { plan }),
      ...(goal === undefined ? {} : { goal }),
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
      ...(contextPressure === undefined ? {} : { contextPressure }),
      ...(changes === undefined ? {} : { changes }),
      turnChanges,
      ...(stats !== undefined && stats.turns > 0 ? { stats } : {}),
      ...(effortIntent === undefined ? {} : { effortIntent }),
    }
    return {
      phase: this.phase,
      ...(this.error === undefined ? {} : { error: this.error }),
      hasApiKey,
      ...(this.runtime.historySource === undefined ? {} : { historySource: this.runtime.historySource }),
      sessions: partitioned.active,
      archivedSessions: partitioned.archived,
      ...(active === undefined ? {} : { active }),
      presets: this.presets,
    }
  }

  /** Whether the currently open conversation has selected this provider route. */
  isProviderInUse(provider: string): boolean {
    return isProviderRouteInUse(provider, this.models?.current.provider, this.activeSessionId !== undefined)
  }

  /**
   * Resolves the effective context window (in tokens) for the active model.
   * Checks the user's custom provider override first, then the bundled model
   * capacity table, and returns undefined if neither is known (falling back to
   * the projection or adapter default).
   */
  private resolvedContextWindow(provider?: string, model?: string): number | undefined {
    if (provider === undefined || model === undefined || model === '') return undefined
    return this.modelMetadata.get(`${provider}/${model}`)?.context?.contextWindow
  }

  /** Typed upstream control-plane client for provider settings services. */
  providerControlClient(): NodeGatewayClient {
    const client = this.requireClient()
    if (!(client instanceof NodeGatewayClient)) throw new Error(vscode.l10n.t('The current Gateway does not support provider settings.'))
    return client
  }

  private projectedModelSelection(): DshModelSelection | undefined {
    const projection = recordValue(this.projections.modelSelection)
    const next = recordValue(projection.next ?? projection.lastUsed)
    if (typeof next.provider !== 'string' || typeof next.model !== 'string') return undefined
    return { provider: next.provider, model: next.model,
      ...(typeof next.reasoningEffort === 'string' ? { reasoningEffort: next.reasoningEffort } : {}),
    }
  }

  private syncModelSelection(): void {
    const current = this.projectedModelSelection()
    if (this.models && current) this.models = { ...this.models, current }
  }

  private async loadModelMetadata(catalog: Pick<SessionModels, 'groups'>): Promise<void> {
    const client = this.requireClient()
    const revision = ++this.modelMetadataRevision
    const results = await Promise.allSettled(catalog.groups.map(async (group) => ({
      provider: group.id, models: await client.modelCapabilities(group.id),
    })))
    if (client !== this.client || revision !== this.modelMetadataRevision) return
    this.modelMetadata.clear()
    for (const result of results) {
      if (result.status !== 'fulfilled') continue
      for (const model of result.value.models) this.modelMetadata.set(`${result.value.provider}/${model.id}`, model)
    }
  }

  /** Refreshes the active session's model catalog after a live provider edit. */
  async refreshModelCatalog(): Promise<void> {
    if (this.activeSessionId === undefined) return
    const catalog = await this.requireClient().sessionModelCatalog()
    await this.loadModelMetadata(catalog)
    this.models = { ...catalog, current: this.projectedModelSelection() ?? this.models?.current ?? catalog.default }
    this.fireChange()
  }

  /** Create one native conversation in the selected project folder; coalesce duplicate clicks. */
  async createSession(agentPreset?: string, folder?: string): Promise<string> {
    if (folder === undefined && this.currentWorkspaceCwds().length > 1) throw new Error(vscode.l10n.t('Choose a project folder before creating a session.'))
    const cwd = folder ?? this.currentWorkspaceCwd()
    if (!cwd || !this.currentWorkspaceCwds().some(root => sameWorkspacePath(root, cwd))) throw new Error(vscode.l10n.t('Open a project folder before creating a session.'))
    const key = JSON.stringify([agentPreset ?? '', cwd])
    const inFlight = this.creatingSessions.get(key)
    if (inFlight !== undefined) return inFlight
    const creating = this.doCreateSession(agentPreset, cwd)
    this.creatingSessions.set(key, creating)
    // Swallow the finally-chained rejection: callers await the original
    // `creating` promise directly, so a failure surfaces to them, and the
    // cleanup must not spawn its own unhandled rejection.
    void creating.finally(() => {
      if (this.creatingSessions.get(key) === creating) this.creatingSessions.delete(key)
    }).catch(() => undefined)
    return creating
  }

  private async doCreateSession(agentPreset: string | undefined, folder: string): Promise<string> {
    const client = this.requireClient()
    const config = this.configuration.get()
    const selectedPreset = agentPreset ?? config.agentPreset
    const project = await this.sessionLocations.refresh(folder)
    if (project.exists !== true) throw new Error(vscode.l10n.t('The project folder is missing or inaccessible.'))
    const workspace = await client.workspaceCreate(project.cwd)
    const created = await client.sessionCreate({ workspaceId: workspace.workspace.workspaceId, agentPreset: selectedPreset })
    this.projectCwds.set(String(created.sessionId), project.cwd)
    if (agentPreset !== undefined) await this.configuration.setAgentPresetIfKnown(agentPreset)
    await this.refreshSessionList()
    this.execution.set(String(created.sessionId), { status: 'ready' })
    this.effectiveCwds.set(String(created.sessionId), project.cwd)
    await this.selectSession(String(created.sessionId))
    // Applying the persisted provider/model pair can fail when the two were
    // persisted out of sync (e.g. provider switched to `commandcode` while the
    // model stayed `deepseek-v4-flash`). selectModel() self-corrects when the
    // catalog is loaded; when it is not, fall back to the provider's first
    // advertised model, and if that is unknown too, let the runtime keep its
    // own default instead of failing session creation.
    try {
      await this.selectModel(config.provider, config.model, config.reasoningEffort, false)
    } catch {
      // selectModel already prefers the same model by bare id suffix; this
      // fallback only runs when the catalog is not loaded yet, so pick the
      // provider's first advertised model and let the runtime settle.
      const providerModels = this.modelsFor(config.provider)
      const fallback = providerModels[0]
      if (fallback !== undefined) {
        await this.selectModel(config.provider, fallback.id, config.reasoningEffort, false)
      }
    }
    const permission = projectionPermissions(this.projections.permissions)?.currentValue
    if (permission !== config.permissionMode) await this.applyPermission(config.permissionMode, false)
    return String(created.sessionId)
  }

  /** Apply a blank-session preset or ordinary model changes without creating another conversation. */
  async applyPromptConfiguration(selection: PromptConfiguration, signals?: PromptEffortSignals): Promise<{ sessionId: string; generation: number }> {
    if (this.subagentAddress !== undefined) {
      throw new Error(vscode.l10n.t('Sub-agent configuration is fixed by its parent session.'))
    }
    let generation = this.selectionGeneration
    let sessionId = this.activeSessionId
    if (sessionId === undefined) {
      sessionId = await this.createSession(selection.agentPreset)
      generation += 1
    } else {
      const summary = this.summaries.get(sessionId)
      const currentPreset = this.sessionPreset(summary) ?? this.configuration.get().agentPreset
      const transition = agentPresetTransition(this.presetSelectable(summary), currentPreset, selection.agentPreset)
      if (transition === 'select-blank-session') {
        await this.selectPreset(selection.agentPreset)
      } else if (transition === 'reject-locked') {
        throw new Error(vscode.l10n.t('This session preset is fixed. Create a new session explicitly to use another preset.'))
      } else {
        await this.configuration.setAgentPresetIfKnown(selection.agentPreset)
      }
    }
    this.assertSelection({ sessionId, generation })
    // 'auto' is an extension-side selection layer carried as a separated intent:
    // the concrete tier in `selection.reasoningEffort` is what the UI shows.
    const intent = selection.reasoningIntent === 'auto' ? selection.reasoningIntent : selection.reasoningEffort
    // Auto mode selects the model as well as the tier: light tasks run on the
    // fastest model, heavy tasks on the deep-reasoning one, everything else
    // keeps the current selection to avoid churn. selectModel() then resolves
    // the 'auto' tier against the chosen model's own reasoning options.
    let targetModel = selection.model
    if (intent === 'auto' && signals !== undefined) {
      const autoModel = pickAutoModel(
        this.modelsFor(selection.provider),
        this.models?.current.model ?? selection.model,
        this.autoSignals(signals),
      )
      if (autoModel !== undefined && autoModel !== targetModel) targetModel = autoModel
    }
    await this.selectModel(selection.provider, targetModel, intent, true, signals)
    this.assertSelection({ sessionId, generation })
    return { sessionId, generation }
  }

  /** The models currently advertised by one provider, in provider order. */
  private modelsFor(provider: string): readonly ModelProfileInput[] {
    return (this.models?.groups.find((group) => group.id === provider)?.models ?? []).map((model) => ({ ...model, inputModalities: this.modelMetadata.get(`${provider}/${model.id}`)?.inputModalities ?? [] }))
  }

  async searchSessions(query: string): Promise<{
    readonly sessionId: string
    readonly snippet: string
    readonly highlights?: readonly (readonly [number, number])[]
  }[]> {
    const normalized = query.trim()
    this.searchAbort?.abort()
    this.searchAbort = undefined
    if (normalized === '') return []
    const abort = new AbortController()
    this.searchAbort = abort
    try {
      const result = await this.requireClient().sessionSearch({ query: normalized, archived: 'include' }, abort.signal)
      if (abort.signal.aborted) return []
      return result.items
        .filter((item) => this.summaries.has(String(item.sessionId)))
        .map((item) => ({
          sessionId: String(item.sessionId),
          snippet: item.snippet,
          ...(Array.isArray(item.highlights) && item.highlights.length > 0 ? { highlights: item.highlights } : {}),
        }))
    } catch (cause) {
      if (abort.signal.aborted) return []
      throw cause
    } finally {
      if (this.searchAbort === abort) this.searchAbort = undefined
    }
  }

  /** Native DSH Schedule deletion; does not resume the owning Session. */
  async deleteSchedule(sessionId: string, scheduleId: string): Promise<void> {
    await this.requireClient().scheduleDelete({ sessionId: sessionId as SessionId, id: scheduleId as never })
    // `schedule/delete` changes host storage and emits `schedule/changed`; the
    // active Session projection is not rewritten by that host mutation. Remove
    // the row locally so the open workbench cannot keep rendering a deleted task
    // until the next follow snapshot.
    if (this.activeSessionId === sessionId && Array.isArray(this.projections.schedule)) {
      this.projections = {
        ...this.projections,
        schedule: this.projections.schedule.filter((entry) => typeof entry !== 'object' || entry === null || (entry as { readonly id?: unknown }).id !== scheduleId),
      }
    }
    this.fireChange()
  }

  /** Native DSH Schedule delivery history, kept read-only for the workbench. */
  async scheduleHistory(_sessionId: string, scheduleId: string, limit = 20): Promise<unknown> {
    return await this.requireClient().scheduleHistory({ id: scheduleId as never, limit })
  }

  /** Browse an exact native cut without invoking follow's implicit promotion. */
  async refreshSessionPreview(sessionId = this.activeSessionId): Promise<void> {
    if (!sessionId || this.activeSessionId !== sessionId) return
    const generation = this.selectionGeneration
    const client = this.requireClient()
    this.previewLoadedAt = Date.now()
    const revision = ++this.previewRevision
    try {
      const preview = await client.sessionPreview(sessionId)
      if (!this.isCurrentSelection(sessionId, generation) || client !== this.client || revision !== this.previewRevision) return
      const page = await client.sessionPage({ address: this.activeFollowAddress() ?? { kind: 'session', sessionId: sessionId as SessionId }, throughSeq: preview.cursor, maxMessages: 80 })
      if (!this.isCurrentSelection(sessionId, generation) || client !== this.client || revision !== this.previewRevision) return
      if (preview.cwd) this.effectiveCwds.set(sessionId, preview.cwd)
      if (preview.projectCwd) this.projectCwds.set(sessionId, preview.projectCwd)
      const summary = this.summaries.get(sessionId)
      if (summary && preview.agentPreset) this.summaries.set(sessionId, { ...summary, agentPreset: preview.agentPreset })
      if (this.execution.get(sessionId)?.status === 'ready') { this.fireChange(); return }
      const records = NodeGatewayClient.expandRecords(page.records as unknown[]) as HistoryEntry[]
      const first = records[0]?.event.seq ?? 0
      // A fresh native read replaces temporary interrupted-turn closers at the same sequence.
      this.entries = [...this.entries.filter(entry => entry.event.seq < first && entry.event.seq <= preview.cursor), ...records]
      this.assistantStream.reset()
      this.historyProjectionDirty = true
      this.hasMore = this.hasMore || page.hasMore
      this.followCursor.set(sessionId, preview.cursor as never)
      this.projections = preview.projections
      this.applyTitleProjection(sessionId, projectionTitle(preview.projections), preview.cursor, true)
      this.syncModelSelection()
      if (this.execution.get(sessionId)?.error === vscode.l10n.t('This session could not be read. Refresh to retry; the original history is preserved.')) this.execution.delete(sessionId)
      this.fireChange()
    } catch (cause) {
      if (!this.isCurrentSelection(sessionId, generation) || client !== this.client || revision !== this.previewRevision) return
      if (this.execution.get(sessionId)?.status !== 'ready') this.execution.set(sessionId, { status: 'unavailable', error: vscode.l10n.t('This session could not be read. Refresh to retry; the original history is preserved.') })
      this.output.appendLine(`[session preview] ${errorMessage(cause)}`)
      this.fireChange()
    }
  }

  /** Explicit user action: acquire the native writer without forking, moving cwd, or adding a prompt. */
  async resumeSession(): Promise<void> {
    const id = this.requireActiveSession()
    if (this.execution.get(id)?.status === 'resuming') return
    const client = this.requireClient()
    const generation = this.selectionGeneration
    if (this.archives.isArchived(id)) throw new Error(vscode.l10n.t('Restore this archived session before continuing.'))
    const attempt = { status: 'resuming' as const }
    this.execution.set(id, attempt)
    this.fireChange()
    try {
      const preview = await client.sessionPreview(id)
      if (!preview.cwd) throw new Error(vscode.l10n.t('The session working directory is unknown.'))
      const location = await this.sessionLocations.refresh(preview.cwd)
      const project = await this.sessionProjectLocation(id, preview.projectCwd)
      const roots = await Promise.all(this.currentWorkspaceCwds().map(cwd => this.sessionLocations.refresh(cwd)))
      if (location.exists !== true) throw new Error(vscode.l10n.t('The session working directory is missing or inaccessible.'))
      if (!roots.some(root => sameWorkspacePath(project?.cwd, root.cwd))) throw new Error(vscode.l10n.t('Open the session project in a VS Code window before continuing.'))
      if (!this.isCurrentSelection(id, generation) || client !== this.client) return
      this.effectiveCwds.set(id, preview.cwd)
      await client.sessionResume(id, preview.cwd)
      if (!this.isCurrentSelection(id, generation) || client !== this.client) return
      this.execution.set(id, { status: 'ready' })
      await this.selectSession(id)
    } catch (cause) {
      if (!this.isCurrentSelection(id, generation) || client !== this.client) return
      const occupied = codeOf(cause).code === 'session/writer-held'
      this.execution.set(id, { status: occupied ? 'occupied' : 'unavailable', error: occupied
        ? vscode.l10n.t('Another DSH runtime owns this session. Release it there, then retry. History remains readable.')
        : vscode.l10n.t('Unable to continue this session: {0}', errorMessage(cause)) })
      this.fireChange()
    } finally {
      if (this.execution.get(id) === attempt) { this.execution.delete(id); this.fireChange() }
    }
  }

  /** Host-side guard also protects stale webview messages and automatic context attachment. */
  async assertSessionWritable(): Promise<void> {
    const before = this.activeSessionId
    const authorized = before !== undefined && (this.execution.get(before)?.status === 'ready' || this.interruptedExecution.has(before))
    if (this.runtimeMutationTask) {
      await this.runtimeMutationTask
      if (authorized && this.activeSessionId === before && this.execution.get(before!)?.status !== 'ready') await this.resumeSession()
    }
    if (this.subagentAddress?.mode === 'one-shot') throw new Error(vscode.l10n.t('One-shot sub-agent history is read-only.'))
    const id = this.requireActiveSession()
    if (this.execution.get(id)?.status !== 'ready') throw new Error(vscode.l10n.t('This session is in preview. Choose Continue here first.'))
    if (this.archives.isArchived(id)) throw new Error(vscode.l10n.t('Restore this archived session before continuing.'))
    const client = this.requireClient()
    const selection = this.selectionToken()
    const preview = await client.sessionPreview(id)
    if (!preview.cwd) throw new Error(vscode.l10n.t('The session working directory is unknown.'))
    const location = await this.sessionLocations.refresh(preview.cwd)
    const project = await this.sessionProjectLocation(id, preview.projectCwd)
    const roots = await Promise.all(this.currentWorkspaceCwds().map(cwd => this.sessionLocations.refresh(cwd)))
    this.assertSelection(selection)
    if (client !== this.client) throw new Error(vscode.l10n.t('The selected session changed. Please send again.'))
    this.effectiveCwds.set(id, preview.cwd)
    if (location.exists !== true || !roots.some(root => sameWorkspacePath(project?.cwd, root.cwd))) {
      this.execution.delete(id)
      this.fireChange()
      throw new Error(vscode.l10n.t('Open the session project in a VS Code window before continuing.'))
    }
  }

  canAttachEditorContext(): boolean {
    const summary = this.activeSessionId ? this.summaries.get(this.activeSessionId) : undefined
    return summary !== undefined && this.sessionListItemWithIsolation(summary).management?.editorContextAvailable === true
  }

  private async sessionProjectLocation(id: string, origin?: string) {
    const original = origin ?? this.projectCwds.get(id) ?? this.summaries.get(id)?.cwd
    if (!original) return undefined
    this.projectCwds.set(id, original)
    const legacy = this.worktrees.recordFor(id)
    const project = legacy && sameWorkspacePath(original, legacy.worktreePath) ? legacy.repoRoot : original
    return this.sessionLocations.refresh(project)
  }

  /** Resolve only from the viewed session's original project, never its mutable cwd. */
  async openSessionProject(): Promise<void> {
    const id = this.requireActiveSession()
    const preview = await this.requireClient().sessionPreview(id)
    if (!preview.cwd) throw new Error(vscode.l10n.t('The session working directory is unknown.'))
    const location = await this.sessionProjectLocation(id, preview.projectCwd)
    if (!location || location.exists !== true) throw new Error(vscode.l10n.t('The session working directory is missing or inaccessible.'))
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(location.cwd), { forceNewWindow: true })
  }

  async selectSession(sessionId: string): Promise<void> {
    if (!this.summaries.has(sessionId)) await this.refreshSessionList()
    if (!this.summaries.has(sessionId)) throw new Error(vscode.l10n.t('Session not found.'))
    this.officialChanges.retryFailed(sessionId)
    // Remember the selection so a reload/reinstall resumes this conversation
    // instead of silently opening a different (or blank) session.
    await this.globalState.update(LAST_SESSION_STATE_KEY, sessionId).then(
      () => undefined,
      () => undefined,
    )
    // A never-written blank draft is not history: when the user switches away,
    // archive it so the draft does not accumulate in the history list.
    const leaving = this.activeSessionId
    if (leaving !== undefined && leaving !== sessionId) {
      const leavingSummary = this.summaries.get(leaving)
      if (leavingSummary?.blank === true) {
        await this.archives.archive(leaving, (id) => this.summaries.has(id)).catch((cause: unknown) => {
          this.output.appendLine(vscode.l10n.t('[gateway] Failed to archive a blank draft session: {0}', errorMessage(cause)))
        })
      }
    }
    const generation = ++this.selectionGeneration
    this.activeSessionId = sessionId
    // Force the follow pump to open a fresh snapshot for the new selection:
    // without this, switching away and back leaves the pump on the old
    // session's live stream (which never re-sends its snapshot), so the
    // conversation renders empty.
    this.followAbort?.abort()
    this.jobsAbort?.abort()
    this.jobOutput.stop()
    this.subagentAddress = undefined
    this.entries = []
    this.historyProjectionDirty = true
    this.assistantStream.reset()
    this.hasMore = false
    this.models = undefined
    this.skills = []
    this.jobs = []
    this.queue = []
    this.subagentCount = 0
    this.subagents = []
    this.projections = {}
    this.previewLoadedAt = 0
    this.commands = projectionCommands(undefined, this.labels)
    this.fireChange()

    const client = this.requireClient()
    const id = sessionId as SessionId

    // History is persistence-backed and can be rendered without a live Agent.
    // The follow stream delivers the snapshot window plus subsequent events
    // (this service owns it only after startEventStreams ran); wait for the
    // snapshot batch so a cold session is useful even if its preset can no
    // longer be resumed.
    if (this.execution.get(sessionId)?.status === 'ready') {
      if (this.streamAbort !== undefined) await this.waitForFollowSnapshot(sessionId)
    } else await this.refreshSessionPreview(sessionId)
    if (!this.isCurrentSelection(sessionId, generation)) return

    // The model catalog is Host-wide. This read does not resume the viewed Session.
    try {
      const models = await client.sessionModelCatalog()
      await this.loadModelMetadata(models)
      if (!this.isCurrentSelection(sessionId, generation)) return
      this.models = { ...models, current: this.projectedModelSelection() ?? models.default }
      this.fireChange()
    } catch (cause) {
      this.output.appendLine(vscode.l10n.t('[gateway] Failed to load the model catalog for session {0}: {1}', sessionId, errorMessage(cause)))
    }
    if (!this.isCurrentSelection(sessionId, generation)) return

    // These catalogs are independent after resume. A missing optional plugin
    // degrades only its panel instead of failing the entire workbench.
    const [skills, subagents, commands] = await Promise.allSettled([
      client.skillList({ sessionId: id }),
      client.subagentList(id),
      this.commandsFor(sessionId),
    ])
    if (!this.isCurrentSelection(sessionId, generation)) return
    if (skills.status === 'fulfilled') this.skills = skills.value.skills
    else this.logOptionalCatalogFailure('Skills', skills.reason)
    if (subagents.status === 'fulfilled') {
      this.subagents = subagents.value.entries
      this.subagentCount = this.subagents.length
    } else this.logOptionalCatalogFailure(vscode.l10n.t('sub-agent'), subagents.reason)
    if (commands.status === 'fulfilled') this.commands = commands.value
    else this.logOptionalCatalogFailure(vscode.l10n.t('slash command'), commands.reason)
    this.fireChange()
  }

  /** Opens ordinary sessions directly and resolves subagent transport through its direct parent. */
  async openSession(sessionId: string): Promise<void> {
    let summary = this.summaries.get(sessionId)
    if (summary === undefined) {
      await this.refreshSessionList()
      summary = this.summaries.get(sessionId)
    }
    if (summary?.origin === 'subagent' && summary.parentSessionId !== undefined) {
      await this.selectSession(String(summary.parentSessionId))
      const child = this.currentSubagentRows().find((entry) => entry.kind === 'child' && String(entry.id) === sessionId)
      if (child === undefined || child.kind !== 'child') throw new Error(vscode.l10n.t('Could not resolve the sub-agent from its parent session.'))
      if (child.mode === 'external') throw new Error(vscode.l10n.t('External tasks do not have a local conversation to open.'))
      await this.selectSubagent(sessionId, child.mode)
      return
    }
    await this.selectSession(sessionId)
  }

  async loadOlder(): Promise<void> {
    const sessionId = this.requireActiveSession()
    const beforeSeq = this.entries[0]?.event.seq
    if (beforeSeq === undefined || !this.hasMore) return
    const address = this.activeFollowAddress()
    if (address === undefined) return
    const cursor = this.followCursor.get(sessionId)
    const generation = this.selectionGeneration
    const client = this.requireClient()
    const page = await client.sessionPage({
      address,
      throughSeq: cursor ?? 0,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
      maxMessages: 60,
    })
    if (sessionId !== this.activeSessionId || generation !== this.selectionGeneration || client !== this.client) return
    const records = NodeGatewayClient.expandRecords(page.records as unknown[]) as HistoryEntry[]
    const existing = new Set(this.entries.map((entry) => entry.event.seq))
    this.entries = [...records.filter((entry) => !existing.has(entry.event.seq)), ...this.entries]
    this.historyProjectionDirty = true
    this.hasMore = page.hasMore
    this.fireChange()
  }

  /** Config-less convenience wrapper over {@link sendPrompt}. */
  async prompt(
    text: string,
    mode: 'queue' | 'steer' = 'queue',
    attachments: readonly PromptAttachment[] = [],
  ): Promise<void> {
    return this.sendPrompt(text, mode, attachments)
  }

  /**
   * Admits one prompt together with its staged configuration. The
   * configuration is never dropped and never mutates a running turn:
   *
   *  - idle fast path: the configuration is applied (awaited) before admission,
   *    so the turn starts with it (same-connection RPC ordering makes this
   *    deterministic);
   *  - busy path: the configuration rides a FIFO pending queue aligned with
   *    the runtime queue and is applied at the next turn boundary, when no
   *    turn is believed to be running;
   *  - locked preset changes are rejected without creating another session.
   */
  async sendPrompt(
    text: string,
    mode: 'queue' | 'steer' = 'queue',
    attachments: readonly PromptAttachment[] = [],
    configuration?: PromptConfiguration,
    signals?: PromptEffortSignals,
    requestId?: string,
  ): Promise<void> {
    // A profile mutation reserves this gate before stopping the runtime.
    // Waiting here prevents a first-run install/restart from dropping a prompt
    // submitted while the mutation was being scheduled.
    const admittedSession = this.activeSessionId
    const hadExecution = admittedSession !== undefined && (this.execution.get(admittedSession)?.status === 'ready' || this.interruptedExecution.has(admittedSession))
    if (this.runtimeMutationTask !== undefined) {
      await this.runtimeMutationTask
      if (hadExecution && this.activeSessionId === admittedSession && this.execution.get(admittedSession!)?.status !== 'ready') await this.resumeSession()
    }
    const normalized = text.trim()
    if (normalized === '' && attachments.length === 0) return
    if (this.activeSessionId === undefined) await this.createSession()
    const sessionId = this.requireActiveSession()

    await this.assertSessionWritable()

    let submission = this.selectionToken()
    const submissionClient = this.requireClient()
    let deferredEntry: PendingConfigEntry | undefined
    if (configuration !== undefined) {
      const summary = this.summaries.get(sessionId)
      const transition = summary === undefined
        ? 'keep-session'
        : agentPresetTransition(
          this.presetSelectable(summary),
          this.sessionPreset(summary) ?? this.configuration.get().agentPreset,
          configuration.agentPreset,
        )
      // Image admission is checked against the session's live selection when
      // the prompt is enqueued, not when its turn starts. A queued image
      // prompt therefore cannot wait for the turn boundary when the staged
      // configuration moves to another model: apply the route change ahead of
      // admission even while a turn is running. The user staged that change
      // explicitly, and DSH snapshots per step, so only later steps observe it.
      const current = this.models?.current
      const currentModel = current?.model.split('/').pop() ?? current?.model
      const stagedModel = configuration.model.split('/').pop() ?? configuration.model
      const changesRoute = current !== undefined
        && (current.provider !== configuration.provider
          || currentModel !== stagedModel)
      const carriesImages = attachments.some((attachment) => attachment.kind === 'image')
      if (transition === 'reject-locked' || !this.pendingQueue.isBusy(sessionId) || (carriesImages && changesRoute)) {
        // Reject a locked preset immediately; otherwise apply an idle draft in order.
        submission = await this.applyPromptConfiguration(configuration, signals)
      } else {
        const entry: PendingConfigEntry = {
          configuration,
          ...(signals === undefined ? {} : { signals }),
        }
        deferredEntry = this.pendingQueue.pend(sessionId, entry)
      }
    } else if (this.isSessionBusy(sessionId)) {
      // Keep the FIFO alignment with the runtime queue: a config-less prompt
      // still owns one queue slot.
      deferredEntry = this.pendingQueue.pend(sessionId, { none: true })
    }

    // Keep the legacy ordering: staged composer settings are applied before a
    // registered slash command is executed, so commands observe that selection.
    if (this.subagentAddress === undefined && this.isRegisteredHostCommand(normalized)) {
      await this.executeHostCommand(normalized)
      return
    }
    // The preset-fork path may have selected a new session above.
    this.assertSelection(submission)
    if (submissionClient !== this.client) throw new Error(vscode.l10n.t('The selected session changed. Please send again.'))
    const target = submission.sessionId
    const subagentAddress = this.subagentAddress
    const promptClient = this.requireClient()
    const ordinarySession = subagentAddress === undefined

    // Optimistic admission marker: a second prompt sent in the same tick must
    // see this session as busy even before the turn events arrive.
    if (ordinarySession) this.pendingQueue.admit(target)

    try {
    const parts: PromptContentPart[] = []
    for (const attachment of attachments) {
      if (ordinarySession && (attachment.kind === 'binary-file' || (attachment.kind === 'file' && !attachment.tooLong))) {
        const file = await promptClient.uploadFile(target, {
          data: attachment.kind === 'binary-file' ? attachment.data : Buffer.from(attachment.text, 'utf8').toString('base64'),
          ...(attachment.file === undefined ? {} : { name: attachment.file }),
        })
        parts.push({ type: 'file', receiptId: file.receiptId })
      } else {
        if (attachment.kind === 'binary-file') throw new Error(vscode.l10n.t('File uploads are not supported in sub-agent conversations.'))
        parts.push(attachmentPart(attachment))
      }
    }
    const content: PromptContentPart[] = [
      ...parts,
      ...(normalized === '' ? [] : [{ type: 'text' as const, text: normalized }]),
    ]
      this.assertSelection(submission)
      if (subagentAddress === undefined) {
        await promptClient.sessionPrompt({
          requestId: requestId === undefined ? newPromptRequestId() : requestId as DshSessionRequestId,
          sessionId: target as SessionId,
          mode,
          content,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
      } else {
        if (subagentAddress.mode === 'one-shot') throw new Error(vscode.l10n.t('One-shot sub-agent history is read-only.'))
        if (content.some((part) => part.type === 'image')) {
          throw new Error(vscode.l10n.t('Image attachments are not supported in sub-agent conversations.'))
        }
        await promptClient.subagentPrompt({
          requestId: requestId === undefined ? newPromptRequestId() : requestId as DshSessionRequestId,
          childSessionId: subagentAddress.childSessionId,
          delivery: mode === 'steer' ? 'steer' : 'queue',
          content: content.flatMap((part) => part.type === 'text' ? [{ type: 'text' as const, text: part.text }] : []),
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })
      }
    } catch (cause) {
      // The message never entered the queue: roll back the admission marker
      // and the pending slot so nothing is applied for a prompt that will
      // never run.
      if (ordinarySession) this.pendingQueue.forget(target)
      if (codeOf(cause).code === 'session/writer-held') {
        this.execution.set(target, { status: 'occupied', error: vscode.l10n.t('Another DSH runtime owns this session. Release it there, then retry. History remains readable.') })
        this.fireChange()
      }
      if (deferredEntry !== undefined) this.pendingQueue.unpend(sessionId, deferredEntry)
      throw cause
    }
  }

  /**
   * Promotes one still-pending queued prompt into the current turn, so it is
   * answered immediately instead of after the running turn completes.
   *
   * The host only accepts a queue steer while the agent is running and the
   * item still sits in the next-turn inbox. When that is refused
   * (`steer-unavailable` — the running turn ended, or the item moved into the
   * next-step inbox) the pending text is withdrawn and re-dispatched: a
   * `steer` prompt interrupts the running turn so the message is answered NOW;
   * when the agent is idle steering is refused again and the queued prompt
   * runs immediately instead. Either way the message goes out instead of
   * staying stranded in the queue dock. An item the turn already claimed
   * (`queue-item-not-found`) is silently ignored, matching the official UI.
   * Items carrying image attachments keep the original error, because their
   * content is a reference that cannot be re-submitted through the prompt
   * contract.
   */
  async steerQueued(itemId: string): Promise<void> {
    await this.assertSessionWritable()
    const sessionId = this.requireActiveSession()
    const client = this.requireClient()
    let response: { readonly code?: string; readonly message?: string }
    try {
      await client.sessionUpdateQueue({ sessionId: sessionId as SessionId, itemId: itemId as MessageId, action: { kind: 'steer' } })
      return
    } catch (cause) {
      response = codeOf(cause)
      if (response.code === 'queue-item-not-found') return
      if (response.code !== 'steer-unavailable') throw new Error(response.message ?? String(cause))
    }
    const item = this.queue.find((candidate) => candidate.id === itemId)
    if (item === undefined || item.message.content.some((block) => (block as { readonly type?: string }).type === 'image')) {
      throw new Error(response.message ?? vscode.l10n.t('This queued prompt is no longer steerable.'))
    }
    const text = item.message.content
      .filter((block): block is { readonly type: 'text'; readonly text: string } => (block as { readonly type?: string }).type === 'text')
      .map((block) => block.text)
      .join('\n')
    if (text.trim() === '') throw new Error(response.message ?? vscode.l10n.t('This queued prompt is no longer steerable.'))
    try {
      await client.sessionUpdateQueue({ sessionId: sessionId as SessionId, itemId: itemId as MessageId, action: { kind: 'remove' } })
    } catch (cause) {
      throw new Error(cause instanceof Error ? cause.message : String(cause))
    }
    const textContent = [{ type: 'text' as const, text }]
    try {
      await client.sessionPrompt({
        requestId: newPromptRequestId(),
        sessionId: sessionId as SessionId,
        mode: 'steer',
        content: textContent,
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
      return
    } catch {
      // The running turn ended; the text goes out as a normal queued prompt.
    }
    try {
      await client.sessionPrompt({
        requestId: newPromptRequestId(),
        sessionId: sessionId as SessionId,
        mode: 'queue',
        content: textContent,
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
    } catch (cause) {
      throw new Error(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /** Withdraws one still-pending queued prompt before the agent claims it. */
  async removeQueued(itemId: string): Promise<void> {
    await this.assertSessionWritable()
    const sessionId = this.requireActiveSession()
    await this.requireClient().sessionUpdateQueue({ sessionId: sessionId as SessionId, itemId: itemId as MessageId, action: { kind: 'remove' } })
    // Removing an item breaks the FIFO alignment between the runtime queue
    // and the pending configurations; drop them instead of applying a stale
    // configuration to the wrong prompt.
    this.pendingQueue.dropForSession(sessionId)
  }

  /** Rewrites the text of one still-pending queued prompt. */
  async editQueued(itemId: string, text: string): Promise<void> {
    await this.assertSessionWritable()
    const sessionId = this.requireActiveSession()
    await this.requireClient().sessionUpdateQueue({ sessionId: sessionId as SessionId, itemId: itemId as MessageId, action: { kind: 'edit', content: [{ type: 'text', text }] } })
    // Same alignment concern as removeQueued: an edited item still occupies
    // its queue slot, but its original configuration intent is no longer
    // reliably attached to it.
    this.pendingQueue.dropForSession(sessionId)
  }

  async cancel(): Promise<void> {
    const sessionId = this.requireActiveSession()
    const restore = this.completions.cancel(sessionId)
    try {
      if (this.subagentAddress === undefined) {
        await this.requireClient().sessionCancel({ sessionId: sessionId as SessionId })
      } else if (this.subagentAddress.mode === 'continuable') {
        await this.requireClient().subagentInterrupt(this.subagentAddress.childSessionId)
      }
    } catch (cause) {
      restore()
      throw cause
    }
  }

  /** Requests native DSH cancellation of one visible background job. */
  async killJob(jobId: string): Promise<void> {
    const sessionId = this.requireActiveSession()
    const job = this.jobs.find(job => String(job.id) === jobId)
    if (!job) {
      throw new Error(vscode.l10n.t('Background job not found.'))
    }
    const client = this.requireClient()
    const stop = vscode.l10n.t('Stop background job')
    if (await vscode.window.showWarningMessage(vscode.l10n.t('Stop background job "{0}"?', job.label), { modal: true }, stop) !== stop) return
    if (client !== this.client) return
    await client.jobKill({ sessionId: sessionId as SessionId, jobId: jobId as DshJobId })
  }

  /** Starts native DSH observation for one visible background job. */
  async followJob(jobId: string): Promise<void> {
    const sessionId = this.requireActiveSession()
    if (!this.jobs.some((job) => String(job.id) === jobId)) {
      throw new Error(vscode.l10n.t('Background job not found.'))
    }
    this.jobOutput.start(this.requireClient(), { sessionId: sessionId as SessionId, jobId: jobId as DshJobId })
  }

  stopFollowingJob(sessionId: string, jobId: string): void {
    if (this.jobOutput.viewFor(sessionId, jobId) === undefined) return
    this.jobOutput.stop()
    this.fireChange()
  }

  async selectSubagent(childSessionId: string, mode: 'one-shot' | 'continuable'): Promise<void> {
    const generation = ++this.selectionGeneration
    const parentSessionId = this.subagentAddress?.childSessionId ?? this.requireActiveSession() as SessionId
    const address: SubagentAddress = {
      parentSessionId,
      childSessionId: childSessionId as SessionId,
      mode,
    }
    const parentReady = this.execution.get(String(parentSessionId))?.status === 'ready'
    const list = await this.requireClient().subagentList(childSessionId)
    if (generation !== this.selectionGeneration) return
    this.followAbort?.abort()
    this.jobsAbort?.abort()
    this.jobOutput.stop()
    this.subagentAddress = address
    if (parentReady && mode === 'continuable') this.execution.set(childSessionId, { status: 'ready' })
    this.activeSessionId = childSessionId
    this.previewLoadedAt = 0
    this.followCursor.set(childSessionId, 0)
    this.entries = []
    this.historyProjectionDirty = true
    this.assistantStream.reset()
    this.hasMore = false
    this.models = undefined
    this.skills = []
    this.jobs = []
    this.queue = []
    this.subagents = list.entries
    this.subagentCount = list.entries.length
    this.projections = {}
    this.fireChange()
  }

  async selectParentSession(): Promise<void> {
    const parent = this.subagentAddress?.parentSessionId
    if (parent === undefined) return
    await this.selectSession(String(parent))
  }

  async selectModel(provider: string, model: string, reasoningEffort?: string, persist = true, signals?: PromptEffortSignals): Promise<void> {
    if (this.execution.get(this.requireActiveSession())?.status !== 'ready') throw new Error(vscode.l10n.t('This session is in preview. Choose Continue here first.'))
    if (this.subagentAddress !== undefined) throw new Error(vscode.l10n.t('Sub-agents use the model selected when they were created.'))
    const sessionId = this.requireActiveSession()
    // Relay catalogs advertise prefixed ids (`deepseek/deepseek-v4-flash`
    // under a `commandcode` group) and the runtime matches selectModel by that
    // exact id, so the catalog id is passed through verbatim.
    let resolvedModel = model
    // The persisted model belongs to the provider the user last used, not
    // necessarily to the provider they are on now. When the catalog is loaded
    // and the requested model is not offered by this provider, fall back to
    // the provider's own first advertised model — never guess by bare id
    // suffix, because the same name under a different provider is a different
    // product.
    const providerModels = this.modelsFor(provider)
    if (providerModels.length > 0 && !providerModels.some((entry) => entry.id === model)) {
      resolvedModel = providerModels[0]!.id
    }
    // 'auto' is an extension-side selection layer: it is translated to one of
    // the model's own tiers here, never forwarded to the harness verbatim.
    let resolved: string | undefined
    if (reasoningEffort !== undefined && reasoningEffort !== '') {
      resolved = resolveEffortIntent(reasoningEffort as EffortIntent, this.reasoningEffortOptions(provider, resolvedModel), this.autoSignals(signals))
    }
    const selectedAt = this.selectionToken()
    const selected = await this.requireClient().sessionSelectModel({
      sessionId: sessionId as SessionId,
      provider,
      model: resolvedModel,
      ...(resolved === undefined ? {} : { reasoningEffort: resolved }),
    })
    this.assertSelection(selectedAt)
    if (this.models !== undefined) this.models = { ...this.models, current: selected.selected }
    // Commit the per-session intent only after the harness accepted the
    // change, so a failed RPC cannot leave a stale intent behind.
    if (reasoningEffort !== undefined && reasoningEffort !== '') {
      await this.metaStore.setEffortIntent(sessionId, isAutoEffort(reasoningEffort) ? 'auto' : reasoningEffort as EffortIntent)
    }
    if (persist) {
      await this.configuration.setProviderIfConfigured(provider)
      // Persist the model unconditionally: relay providers expose ids outside
      // the bundled MODEL_OPTIONS whitelist, and leaving the default model as
      // `deepseek-v4-flash` while the provider is `commandcode` makes every
      // new session fail with "no configured model".
      await this.configuration.setModelId(resolvedModel)
      if (resolved !== undefined) await this.configuration.setReasoningEffortIfKnown(resolved)
    }
    this.fireChange()
  }

  async selectReasoning(reasoningEffort: string): Promise<void> {
    const current = this.models?.current
    if (current === undefined) throw new Error(vscode.l10n.t('The model catalog for the current session has not loaded yet.'))
    await this.selectModel(current.provider, current.model, reasoningEffort)
  }

  async toggleSessionPin(sessionId: string): Promise<void> {
    if (!this.summaries.has(sessionId)) throw new Error(vscode.l10n.t('Session not found.'))
    const result = this.pinnedFromHost.includes(sessionId)
      ? await this.requireClient().workspaceUnpinSession({ sessionId: sessionId as SessionId })
      : await this.requireClient().workspacePinSession({ sessionId: sessionId as SessionId })
    this.pinnedFromHost = result.pinnedSessionIds.map(String)
    this.fireChange()
  }

  async setSessionTags(sessionId: string, tags: readonly string[]): Promise<void> {
    if (!this.summaries.has(sessionId)) throw new Error(vscode.l10n.t('Session not found.'))
    await this.metaStore.updateMeta(sessionId, (meta) => setTags(meta, tags))
    this.fireChange()
  }

  /** True when a prompt sent right now would queue behind a running turn. */
  private isSessionBusy(sessionId: string): boolean {
    return this.pendingQueue.isBusy(sessionId)
  }

  /** Whether the active session's host command catalog contains a slash command. */
  hasHostCommand(name: string): boolean {
    return this.commands.some((command) => command.kind === 'host' && command.name === name)
  }

  async selectPreset(agentPreset: string): Promise<void> {
    if (this.execution.get(this.requireActiveSession())?.status !== 'ready') throw new Error(vscode.l10n.t('This session is in preview. Choose Continue here first.'))
    const presetTarget = this.selectionToken()
    const current = this.summaries.get(presetTarget.sessionId)
    const selectable = this.presetSelectable(current)
    if (!selectable && this.sessionPreset(current) !== agentPreset) throw new Error(vscode.l10n.t('This session preset is fixed. Create a new session explicitly to use another preset.'))
    this.assertSelection(presetTarget)
    const sessionId = presetTarget.sessionId
    const summary = sessionId === undefined ? undefined : this.summaries.get(sessionId)
    if (sessionId !== undefined && summary !== undefined && this.presetSelectable(summary)) {
      await this.requireClient().agentPresetSelect(sessionId as SessionId, agentPreset)
      this.assertSelection(presetTarget)
      this.summaries.set(sessionId, { ...summary, agentPreset })
    }
    await this.configuration.setAgentPresetIfKnown(agentPreset)
    this.fireChange()
  }

  async selectPermission(value: string): Promise<void> {
    if (value === 'custom') return
    if (!isPermissionPresetId(value)) {
      throw new Error(vscode.l10n.t('Unknown sandbox permission preset: {0}', value))
    }
    await this.applyPermission(value, true)
  }

  /** Refreshes the slash-command menu from the active session's host registration. */
  async refreshCommands(): Promise<void> {
    const sessionId = this.activeSessionId
    if (sessionId === undefined) return
    const generation = this.selectionGeneration
    try {
      const commands = await this.commandsFor(sessionId)
      if (!this.isCurrentSelection(sessionId, generation)) return
      this.commands = commands
    } catch (cause) {
      if (!this.isCurrentSelection(sessionId, generation)) return
      this.commands = projectionCommands(undefined, this.labels)
      this.output.appendLine(vscode.l10n.t('[gateway] Failed to refresh the command list: {0}', errorMessage(cause)))
    }
    this.fireChange()
  }

  async setPlanMode(active: boolean): Promise<void> {
    await this.executeHostCommand(active ? '/plan' : '/plan off')
  }

  async createGoal(objective: string): Promise<void> {
    await this.assertSessionWritable()
    const sessionId = this.requireActiveSession()
    await this.requireClient().goalCreate(sessionId as SessionId, { objective })
  }

  async mutateGoal(action: 'pause' | 'resume' | 'complete' | 'clear'): Promise<void> {
    await this.assertSessionWritable()
    const sessionId = this.requireActiveSession()
    const goal = projectionGoal(this.projections.goal)
    if (goal === undefined) throw new Error(vscode.l10n.t('The current session has no goal.'))
    const ref = { id: goal.id as never, revision: goal.revision }
    await this.requireClient().goalAction(action, sessionId as SessionId, ref)
  }

  async rename(title: string): Promise<void> {
    await this.assertSessionWritable()
    const sessionId = this.requireActiveSession()
    const renamed = await this.requireClient().sessionRename({ sessionId: sessionId as SessionId, title })
    this.applyTitleProjection(sessionId, renamed.title, renamed.seq)
    this.fireChange()
  }

  async fork(atSeq?: number): Promise<void> {
    const sessionId = this.requireActiveSession()
    const forked = await this.requireClient().sessionFork({
      sessionId: sessionId as SessionId,
      ...(atSeq === undefined ? {} : { atSeq }),
    })
    await this.refreshSessionList()
    await this.selectSession(String(forked.sessionId))
  }

  /** Reloads the session list after an external import and optionally opens one. */
  async reloadSessions(selectSessionId?: string): Promise<void> {
    await this.refreshSessionList()
    await this.hydrateHistoryTitles()
    if (selectSessionId !== undefined && this.summaries.has(selectSessionId)) {
      await this.selectSession(selectSessionId)
    }
  }

  /** A new shared root can lack this Host's title cache. Warm visible metadata without resuming Agents. */
  private async hydrateHistoryTitles(): Promise<void> {
    const client = this.requireClient()
    const pending = this.orderedSummaries().filter(summary => this.inCurrentWorkspace(summary)
      && !this.archives.isArchived(String(summary.sessionId))).slice(0, 40)
    const run = async (): Promise<void> => {
      while (pending.length && client === this.client) {
        const summary = pending.shift()!
        const id = String(summary.sessionId)
        try {
          const preview = await client.sessionPreview(id)
          if (client !== this.client || !this.summaries.has(id)) continue
          const current = this.summaries.get(id)!
          if (current.projections?.kind === 'sequenced' && current.projections.asOfSeq > preview.cursor) continue
          this.applyTitleProjection(id, projectionTitle(preview.projections), preview.cursor, true)
          if (preview.agentPreset) this.summaries.set(id, { ...this.summaries.get(id)!, agentPreset: preview.agentPreset })
          if (preview.projectCwd) this.projectCwds.set(id, preview.projectCwd)
        } catch { /* A damaged old record remains visible; selection exposes its native read failure. */ }
      }
    }
    await Promise.all(Array.from({ length: 4 }, run))
    if (client === this.client) this.fireChange()
  }

  /**
   * Hides one history row from grouping surfaces via the official Harness
   * archive set. Blank drafts may be archived too, so an unwanted
   * new-conversation stub can be hidden; unknown ids are a no-op.
   */
  async archiveSession(id: string): Promise<void> {
    try {
      await this.archives.archive(id, (sessionId) => this.summaries.has(sessionId))
    } catch (cause) {
      if (!(cause instanceof DshRemoteError) || cause.code !== 'workspace/session-active') throw cause
      const details = cause.details as { readonly activity?: readonly unknown[] } | undefined
      const labels: Record<string, string> = { turn: vscode.l10n.t('Running turn'), subagent: vscode.l10n.t('Sub-agents'),
        job: vscode.l10n.t('Background jobs'), schedule: vscode.l10n.t('Scheduled reminders') }
      const lines = archiveActivityLines(details?.activity, kind => labels[kind] ?? kind)
      const stopAndArchive = vscode.l10n.t('Stop and archive')
      const choice = await vscode.window.showWarningMessage(
        vscode.l10n.t('Session "{0}" still has active work{1}. Stop it and archive the session?', this.sessionTitle(id), lines.length > 0 ? vscode.l10n.t(' ({0} active items)', lines.length) : ''),
        { modal: true, detail: lines.join('\n') },
        stopAndArchive,
      )
      if (choice !== stopAndArchive) return
      await this.archives.archive(id, (sessionId) => this.summaries.has(sessionId), true)
    }
  }

  /**
   * Returns the unified diff between an isolated session's branch and its base
   * branch, for the "Review diff" end-of-session action.
   */
  async worktreeDiff(sessionId: string): Promise<string | undefined> {
    return this.worktrees.diffText(sessionId)
  }

  /** The worktree record for one session, if isolated (host-side triage reads it). */
  worktreeRecord(sessionId: string): { readonly baseBranch: string; readonly branch: string } | undefined {
    const record = this.worktrees.recordFor(sessionId)
    return record === undefined ? undefined : { baseBranch: record.baseBranch, branch: record.branch }
  }

  /** The currently open session id, if any. */
  openSessionId(): string | undefined {
    return this.activeSessionId
  }

  /**
   * The worktree root of the currently active session, when isolated. File
   * references rendered for that conversation resolve against this root first,
   * so links point at the copy the agent actually edited.
   */
  activeWorktreeRoot(): string | undefined {
    return this.activeSessionId === undefined ? undefined : this.effectiveCwds.get(this.activeSessionId) ?? this.summaries.get(this.activeSessionId)?.cwd
  }

  /** Merges an isolated session's branch back into its base branch. */
  async worktreeMerge(sessionId: string): Promise<{ ok: boolean; message: string }> {
    const outcome = await this.worktrees.mergeBack(sessionId)
    if (outcome.ok) {
      await this.refreshSessionList()
      this.fireChange()
    }
    return outcome
  }

  /** Removes an isolated session's worktree and branch; the session log stays. */
  async worktreeDiscard(sessionId: string): Promise<{ ok: boolean; message: string }> {
    const outcome = await this.worktrees.discard(sessionId)
    if (outcome.ok) {
      await this.refreshSessionList()
      this.fireChange()
    }
    return outcome
  }

  /** Removes worktrees whose session no longer exists (deleted or crashed mid-create). */
  async cleanupOrphanWorktrees(): Promise<string[]> {
    const live = new Set(this.summaries.keys())
    const removed = await this.worktrees.cleanupOrphans(live)
    if (removed.length > 0) {
      this.output.appendLine(vscode.l10n.t('[gateway] Removed {0} orphaned worktree(s): {1}', removed.length, removed.join(', ')))
      this.fireChange()
    }
    return removed
  }

  /** Brings a DSH-archived session back to this workbench's default list. */
  async restoreSession(sessionId: string): Promise<void> {
    await this.archives.restore(sessionId)
  }

  /** Downloads the current session's log ZIP (with descendants) for saving. */
  async exportSession(sessionId?: string, includeDescendants = true): Promise<Uint8Array> {
    const client = this.requireClient()
    if (!(client instanceof NodeGatewayClient)) throw new Error(vscode.l10n.t('The current Gateway does not support session export.'))
    const id = sessionId ?? this.requireActiveSession()
    return await client.exportSession(id, includeDescendants)
  }

  async answerApproval(key: string, outcome: 'allowed-once' | 'rejected'): Promise<void> {
    await this.respondToInteraction(key, 'approval', { kind: 'result', value: outcome })
  }

  async answerQuestions(
    key: string,
    answers: readonly { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }[],
  ): Promise<void> {
    await this.respondToInteraction(key, 'question', {
      kind: 'result',
      value: {
        answers: answers.map((answer) => ({
          id: answer.id,
          selected: [...answer.selected],
          ...(answer.custom === undefined || answer.custom.trim() === '' ? {} : { custom: answer.custom.trim() }),
        })),
      },
    })
  }

  dispose(): void {
    this.disconnect()
    this.runtimeSubscription.dispose()
    this.sessionLocations.dispose()
    this.changeEmitter.dispose()
    this.completionEmitter.dispose()
  }

  private startEventStreams(): void {
    this.streamAbort?.abort()
    this.completions.clear()
    this.interactions.disconnect()
    this.fireChange()
    const abort = new AbortController()
    this.streamAbort = abort
    void this.pumpControl(abort.signal)
    void this.pumpRemoteEvents(abort.signal)
    void this.pumpWorkspace(abort.signal)
    void this.pumpActiveFollow(abort.signal)
    void this.pumpActiveJobs(abort.signal)
  }

  /** Host-wide live state (queue/jobs/projections): `session/control`. */
  private async pumpControl(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        for await (const frame of this.requireClient().sessionControl(signal)) {
          this.handleControl(frame)
          this.markConnected()
        }
      } catch (cause) {
        if (!signal.aborted) this.output.appendLine(vscode.l10n.t('[gateway] Reconnecting control stream: {0}', errorMessage(cause)))
      }
      if (!signal.aborted) await this.waitToReconnect(signal)
    }
  }

  /** Host-wide forwarded events (session added/removed/status, commands, …): `$events`. */
  private async pumpRemoteEvents(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let generation: number | undefined
      try {
        for await (const remote of this.requireClient().remoteEvents(signal)) {
          // Abort can race a buffered frame from the old socket.
          if (signal.aborted) break
          if (remote.type === 'ready') {
            generation = this.interactions.beginConnection(remote.clientId)
            this.markConnected()
            continue
          }
          if (remote.type === 'waterfall') {
            if (generation !== undefined) this.handleWaterfall(remote, generation)
            continue
          }
          if (remote.type === 'cancel') {
            if (generation !== undefined && this.interactions.cancel(remote.eventId, generation)) this.fireChange()
            continue
          }
          if (remote.type === 'emit') {
            this.handleRemoteEvent(remote.event, remote.args)
          }
        }
      } catch (cause) {
        if (!signal.aborted) this.output.appendLine(vscode.l10n.t('[gateway] Reconnecting remote-event stream: {0}', errorMessage(cause)))
      } finally {
        // A host replays live requests after the next ready frame. Drop old
        // delivery/client IDs even if no cancellation arrived before the loss.
        if (generation !== undefined && this.interactions.disconnect(generation)) this.fireChange()
        if (!signal.aborted) this.completions.clear()
      }
      if (!signal.aborted) await this.waitToReconnect(signal)
    }
  }

  /** Workspace/browse state (archived set): `workspace/follow`. */
  private async pumpWorkspace(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        for await (const frame of this.requireClient().workspaceFollow(signal)) {
          this.handleWorkspace(frame)
          this.markConnected()
        }
      } catch (cause) {
        if (!signal.aborted) this.output.appendLine(vscode.l10n.t('[gateway] Reconnecting workspace stream: {0}', errorMessage(cause)))
      }
      if (!signal.aborted) await this.waitToReconnect(signal)
    }
  }

  /** Keeps the active session's follow stream in sync with the current selection. */
  private async pumpActiveFollow(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (this.activeSessionId === undefined) {
        await this.waitToReconnect(signal)
        continue
      }
      const sessionId = this.activeSessionId
      if (this.execution.get(sessionId)?.status !== 'ready') {
        if (Date.now() - this.previewLoadedAt > 5_000) await this.refreshSessionPreview(sessionId).catch(() => undefined)
        await this.waitToReconnect(signal)
        continue
      }
      const address = this.activeFollowAddress()
      if (address === undefined) {
        await this.waitToReconnect(signal)
        continue
      }
      const followAddress = address
      // A per-follow abort lets selectSession force a fresh snapshot when the
      // selection changes. Without it the pump can sit idle on the old
      // session's live stream (which never re-sends its snapshot), so a
      // switched-away-and-back session renders an empty conversation.
      const followAbort = new AbortController()
      this.followAbort = followAbort
      const onSharedAbort = (): void => followAbort.abort()
      signal.addEventListener('abort', onSharedAbort, { once: true })
      try {
        for await (const frame of this.requireClient().sessionFollow({ address: followAddress as DshSessionAddress, maxMessages: 80 }, followAbort.signal)) {
          if (signal.aborted || followAbort.signal.aborted || this.activeSessionId !== sessionId) break
          this.handleFollowFrame(sessionId, frame)
          this.markConnected()
        }
      } catch (cause) {
        if (!signal.aborted && !followAbort.signal.aborted) {
          this.output.appendLine(vscode.l10n.t('[gateway] Reconnecting session stream: {0}', errorMessage(cause)))
        }
      }
      signal.removeEventListener('abort', onSharedAbort)
      if (this.followAbort === followAbort) this.followAbort = undefined
      if (!signal.aborted && !followAbort.signal.aborted && this.activeSessionId === sessionId) await this.waitToReconnect(signal)
    }
  }

  /** Keeps the active session's native DSH 0.2.1 background-job roster current. */
  private async pumpActiveJobs(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (this.activeSessionId === undefined) {
        await pauseJobStream(signal)
        continue
      }
      const sessionId = this.activeSessionId
      if (this.execution.get(sessionId)?.status !== 'ready' && this.subagentAddress === undefined) { await pauseJobStream(signal); continue }
      const jobsAbort = new AbortController()
      this.jobsAbort = jobsAbort
      const onSharedAbort = (): void => jobsAbort.abort()
      signal.addEventListener('abort', onSharedAbort, { once: true })
      try {
        for await (const frame of this.requireClient().jobList({ sessionId: sessionId as SessionId }, jobsAbort.signal)) {
          if (signal.aborted || jobsAbort.signal.aborted || this.activeSessionId !== sessionId) break
          if (frame.type === 'rows') {
            this.jobs = frame.jobs
            this.fireChange()
          }
        }
      } catch (cause) {
        if (!signal.aborted && !jobsAbort.signal.aborted) {
          this.output.appendLine(vscode.l10n.t('[gateway] Reconnecting job stream: {0}', errorMessage(cause)))
        }
      } finally {
        signal.removeEventListener('abort', onSharedAbort)
        if (this.jobsAbort === jobsAbort) this.jobsAbort = undefined
      }
      if (!signal.aborted && !jobsAbort.signal.aborted && this.activeSessionId === sessionId) await pauseJobStream(signal)
    }
  }

  private currentSubagentRows(): readonly SubagentListEntry[] {
    const catalog = this.projections.subagentCatalog
    return Array.isArray(catalog) ? subagentCatalogRows(catalog as SubagentCatalogEntry[], this.summaries) : this.subagents
  }

  private activeFollowAddress(): DshSessionAddress | undefined {
    if (this.activeSessionId === undefined) return undefined
    if (this.subagentAddress !== undefined) {
      return { kind: 'subagent', parentSessionId: this.subagentAddress.parentSessionId, childSessionId: this.subagentAddress.childSessionId, mode: this.subagentAddress.mode }
    }
    return { kind: 'session', sessionId: this.activeSessionId as SessionId }
  }

  private handleFollowFrame(sessionId: string, frame: FollowFrame): void {
    if (frame.type === 'assistant-stream') {
      this.assistantStream.accept(frame.frame)
      // Stream deltas change only the live partial; keep the durable
      // transcript projection cached until a durable history event arrives.
      this.streamProjectionDirty = true
      this.fireChange()
      return
    }
    if (frame.type === 'snapshot') {
      const records = NodeGatewayClient.expandRecords(frame.records as unknown[]) as HistoryEntry[]
      this.followCursor.set(sessionId, frame.cursor)
      // Merging keeps events received during the read (and repair re-reads).
      this.entries = mergeHistory(records, this.entries)
      this.historyProjectionDirty = true
      this.assistantStream.reset(frame.assistantStream)
      for (const { event } of this.entries) this.assistantStream.settle(event)
      this.hasMore = frame.hasMore
      this.projections = recordValue((frame.projections as { readonly values?: Record<string, unknown> } | undefined)?.values)
      const directory = this.projections.workingDirectory
      if (typeof directory === 'string') this.effectiveCwds.set(sessionId, directory)
      this.queue = inboxQueue(this.projections.inbox)
      this.syncModelSelection()
      this.applyTitleProjection(sessionId, projectionTitle((frame.projections as { readonly values?: Record<string, unknown> } | undefined)?.values), frame.cursor)
      this.resolveFollowSnapshotWaiter(sessionId)
      this.fireChange()
      return
    }
    const event = frame.event as unknown as HistoryEntry['event']
    this.acceptEvent({ event })
    this.assistantStream.settle(event)
    const summary = this.summaries.get(sessionId)
    if (summary !== undefined) {
      this.summaries.set(sessionId, {
        ...summary,
        updatedAt: Math.max(summary.updatedAt, event.time),
        blank: event.type === 'turn/start' ? false : summary.blank,
      })
    }
    if (event.type === 'turn/end') {
      this.pendingQueue.release(sessionId)
      // Background-session turn/end notifications are NOT raised here: this handler is only ever invoked
      // by pumpActiveFollow(), which breaks its loop the moment activeSessionId changes (see the check just
      // before handleFollowFrame is called) — so `sessionId` below is always the active session already.
      // The `api-session/status` branch of handleRemoteEvent() is the host-wide signal used instead.
    }
    this.fireChange()
  }

  private handleControl(frame: ControlFrame): void {
    const active = this.activeSessionId
    if (frame.type === 'baseline') {
      this.queue = []
      this.projections = {}
      if (frame.value.projections !== undefined && active !== undefined) {
        for (const [sessionId, projection] of Object.entries(frame.value.projections)) {
          const value = (projection as { readonly values?: Record<string, unknown> }).values ?? {}
          if (sessionId === active) {
            this.projections = { ...value }
            this.queue = inboxQueue(value.inbox)
          }
          const summary = this.summaries.get(sessionId)
          if (summary) this.summaries.set(sessionId, { ...summary, projections: { ...projection, kind: 'sequenced' } })
          this.applyTitleProjection(sessionId, projectionTitle(value), projection.asOfSeq)
        }
      }
    } else if (frame.type === 'projection') {
      const summary = this.summaries.get(String(frame.sessionId))
      if (summary) this.summaries.set(String(frame.sessionId), { ...summary, projections: {
        kind: 'sequenced', asOfSeq: frame.seq,
        values: { ...summary.projections?.values, ...Object.fromEntries(frame.changes.map(change => [change.key, change.val])) },
      } })
      for (const { key, val } of frame.changes) {
        if (String(frame.sessionId) === active) {
          this.projections[key] = val
          if (key === 'inbox') this.queue = inboxQueue(val)
          if (key === 'workingDirectory' && typeof val === 'string') this.effectiveCwds.set(String(frame.sessionId), val)
        }
        if (key === 'title') this.applyTitleProjection(String(frame.sessionId), typeof val === 'string' ? val : undefined, frame.seq)
      }
    }
    this.syncModelSelection()
    this.fireChange()
  }

  private handleRemoteEvent(event: string, args: readonly unknown[]): void {
    if (event === 'api-session/added') {
      const summary = args[0] as SessionSummary | undefined
      if (summary !== undefined) this.summaries.set(String(summary.sessionId), summary)
      void this.refreshSessionList()
    } else if (event === 'api-session/removed') {
      const removed = String(args[0] ?? '')
      this.officialChanges.remove(removed)
      this.execution.delete(removed)
      this.effectiveCwds.delete(removed)
      this.projectCwds.delete(removed)
      this.observedTitles.delete(removed)
      this.summaries.delete(removed)
      this.pendingQueue.dropForSession(removed)
      this.pendingQueue.forget(removed)
      this.metaStore.removeSession(removed)
      this.interactions.removeSession(removed)
      this.completions.remove(removed)
    } else if (event === 'api-session/status') {
      const id = String(args[0] ?? '')
      const running = args[1] === true
      const summary = this.summaries.get(id)
      if (summary !== undefined) this.summaries.set(id, { ...summary, running, blank: running ? false : summary.blank })
      if (!running) this.pendingQueue.forget(id)
      const completion = this.completions.status(id, running)
      // Host-wide live edges cover both foreground and background conversations.
      // Child agents are part of their parent's work, not separate desktop alerts.
      if (completion !== undefined && summary !== undefined && summary.parentSessionId === undefined && summary.origin !== 'subagent') {
        this.completionEmitter.fire({ title: this.sessionTitle(id), failed: completion.failed })
      }
    } else if (event === 'api-session/activity') {
      const id = String(args[0] ?? '')
      const updatedAt = typeof args[1] === 'number' ? args[1] : undefined
      const summary = this.summaries.get(id)
      if (summary !== undefined && updatedAt !== undefined) this.summaries.set(id, { ...summary, updatedAt: Math.max(summary.updatedAt, updatedAt) })
    } else if (event === 'api-session/error') {
      const id = String(args[0] ?? '')
      const message = String(args[1] ?? '')
      this.completions.fail(id)
      this.output.appendLine(`[agent ${id}] ${message}`)
    } else if (event === 'commands/change' || event === 'agent-preset/selected') {
      void this.refreshCommands()
    } else if (event === 'llm/adapters-updated' || event === 'settings/document-updated') {
      void Promise.all([
        this.connectionSettings.refresh(),
        this.refreshModelCatalog(),
      ]).catch((cause: unknown) => {
        this.output.appendLine(vscode.l10n.t('[gateway] Failed to refresh provider settings: {0}', errorMessage(cause)))
      })
    }
    this.fireChange()
  }

  private handleWaterfall(frame: RemoteWaterfallEvent, generation: number): void {
    const pending = this.interactions.receive(frame, generation)
    if (pending === undefined) return
    this.fireChange()
    if (pending.sessionId === this.activeSessionId) return
    this.notifyPendingInteraction(pending)
  }

  /** Navigation does not own a request; its originating agent/session does. */
  private notifyPendingInteraction(pending: PendingInteraction): void {
    const title = this.sessionTitle(pending.sessionId)
    const actionLabel = vscode.l10n.t('Switch to conversation')
    const notification = pending.kind === 'approval'
      ? vscode.window.showWarningMessage(
        vscode.l10n.t('Harness session "{0}" requires approval for tool "{1}".', title, pending.view.toolName),
        actionLabel,
      )
      : vscode.window.showInformationMessage(
        vscode.l10n.t('Harness session "{0}" is waiting for your answer.', title),
        actionLabel,
      )
    void notification.then((action) => {
      // Toasts can outlive a cancellation or socket reconnect.
      if (action !== actionLabel || !this.interactions.has(pending.key)) return
      void this.openSession(pending.sessionId)
        .then(() => vscode.commands.executeCommand('deepseekHarness.chatView.focus'))
        .catch((err: unknown) => {
          this.output.appendLine(vscode.l10n.t('[gateway] Failed to switch session: {0}', errorMessage(err)))
        })
    })
  }

  private handleWorkspace(frame: unknown): void {
    const value = frame as {
      readonly type?: string
      readonly value?: { readonly archivedSessionIds?: readonly unknown[]; readonly pinnedSessionIds?: readonly unknown[]; readonly items?: readonly unknown[] }
      readonly archivedSessionIds?: readonly unknown[]
      readonly pinnedSessionIds?: readonly unknown[]
      readonly workspace?: unknown
      readonly workspaceId?: unknown
    }
    if (value.type === 'environment' || value.type === 'environmentRemoved') return
    const isFullSnapshot = value.type === 'baseline' || value.type === 'replace'
    const archived = isFullSnapshot ? value.value?.archivedSessionIds : value.type === 'archived' ? value.archivedSessionIds : undefined
    const pinned = isFullSnapshot ? value.value?.pinnedSessionIds : value.type === 'pinned' ? value.pinnedSessionIds : undefined
    if (archived !== undefined) {
      this.archivedFromHost = archived.map(String)
      // A host snapshot is authoritative: establish the baseline before
      // installing the set so the sweep inside install() treats the archived
      // ids as authoritative, even on the first frame.
      this.archives.installFromHost(this.archivedFromHost)
    }
    if (pinned !== undefined) this.pinnedFromHost = pinned.map(String)
    if (isFullSnapshot && value.value?.items !== undefined) this.installWorkspaceOrder(value.value.items)
    if (value.type === 'upsert') this.installWorkspaceView(value.workspace)
    if (value.type === 'remove' && value.workspaceId === this.workspaceOrderOwner) {
      this.workspaceSessionOrder = []
      this.workspaceOrderOwner = undefined
    }
    if (value.type === 'baseline' && pinned !== undefined && !this.legacyPinMigrationStarted) {
      this.legacyPinMigrationStarted = true
      void this.migrateLegacyPins()
    }
    this.fireChange()
  }

  private installWorkspaceOrder(items: readonly unknown[]): void {
    const current = this.currentWorkspaceCwd()
    const rows = items.flatMap((value) => {
      const row = this.workspaceView(value)
      return row === undefined ? [] : [row]
    })
    const matching = rows.find(row => sameWorkspacePath(row.path, current))
    this.workspaceOrderOwner = matching?.workspaceId
    this.workspaceSessionOrder = matching?.sessionIds ?? []
  }

  private installWorkspaceView(value: unknown): void {
    const row = this.workspaceView(value)
    if (row === undefined) return
    const current = this.currentWorkspaceCwd()
    if (!sameWorkspacePath(row.path, current)) return
    this.workspaceOrderOwner = row.workspaceId
    this.workspaceSessionOrder = [...row.sessionIds]
  }

  private workspaceView(value: unknown): { readonly workspaceId: string; readonly path: string; readonly sessionIds: readonly string[] } | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
    const record = value as { readonly workspaceId?: unknown; readonly path?: unknown; readonly sessionIds?: unknown }
    if (typeof record.workspaceId !== 'string' || typeof record.path !== 'string' || !Array.isArray(record.sessionIds)) return undefined
    return { workspaceId: record.workspaceId, path: record.path, sessionIds: record.sessionIds.filter((id): id is string => typeof id === 'string') }
  }

  /** Moves legacy local pins into DSH once the native baseline is known. */
  private async migrateLegacyPins(): Promise<void> {
    const client = this.client
    if (client === undefined) return
    let failed = false
    for (const sessionId of this.metaStore.legacyPinnedSessionIds()) {
      if (this.client !== client) return
      if (this.pinnedFromHost.includes(sessionId)) {
        await this.metaStore.clearLegacyPin(sessionId).catch(() => { failed = true })
        continue
      }
      try {
        const result = await client.workspacePinSession({ sessionId: sessionId as SessionId })
        if (this.client !== client) return
        this.pinnedFromHost = result.pinnedSessionIds.map(String)
        await this.metaStore.clearLegacyPin(sessionId)
      } catch (cause) {
        failed = true
        this.output.appendLine(vscode.l10n.t('[gateway] Failed to migrate the pin for session {0}: {1}', sessionId, errorMessage(cause)))
      }
    }
    if (this.client !== client) return
    if (failed) this.legacyPinMigrationStarted = false
    this.fireChange()
  }

  private acceptEvent(entry: HistoryEntry): void {
    const lastSeq = this.entries.at(-1)?.event.seq
    if (lastSeq !== undefined && entry.event.seq > lastSeq + 1) {
      void this.repairHistory()
      return
    }
    const existing = this.entries.findIndex((value) => value.event.seq === entry.event.seq)
    if (existing >= 0) this.entries[existing] = entry
    else this.entries.push(entry)
    this.historyProjectionDirty = true
  }

  private resolveFollowSnapshotWaiter(sessionId: string): void {
    const resolve = this.followSnapshotWaiters.get(sessionId)
    this.followSnapshotWaiters.delete(sessionId)
    resolve?.()
  }

  /** Awaits the follow snapshot for `sessionId` (bounded; moves on without it). */
  private async waitForFollowSnapshot(sessionId: string, timeoutMs = 10_000): Promise<void> {
    const waiter = new Promise<void>((resolve) => {
      this.followSnapshotWaiters.set(sessionId, resolve)
    })
    const timer = setTimeout(() => this.resolveFollowSnapshotWaiter(sessionId), timeoutMs)
    try {
      await waiter
    } finally {
      clearTimeout(timer)
    }
  }

  private followAddressFor(sessionId: string): DshSessionAddress | undefined {
    const summary = this.summaries.get(sessionId)
    if (summary?.origin === 'subagent' && summary.parentSessionId !== undefined) {
      return { kind: 'subagent', parentSessionId: summary.parentSessionId, childSessionId: sessionId as SessionId, mode: summary.origin === 'subagent' ? 'continuable' : 'one-shot' }
    }
    return { kind: 'session', sessionId: sessionId as SessionId }
  }

  private async repairHistory(): Promise<void> {
    if (this.activeSessionId === undefined) return
    try {
      const address = this.activeFollowAddress()
      if (address === undefined) return
      // The follow stream heals itself on reconnect; a full page re-read is
      // only needed when the stream is absent, so refresh via the control
      // baseline instead of a second history RPC.
      await this.refreshSessionList()
      const cursor = this.followCursor.get(this.activeSessionId)
      if (cursor !== undefined) {
        const page = await this.requireClient().sessionPage({
          address,
          throughSeq: cursor,
          maxMessages: 80,
        })
        this.entries = NodeGatewayClient.expandRecords(page.records as unknown[]) as HistoryEntry[]
        this.historyProjectionDirty = true
        this.hasMore = page.hasMore
      }
      this.fireChange()
    } catch (cause) {
      this.output.appendLine(vscode.l10n.t('[gateway] Failed to repair session history: {0}', errorMessage(cause)))
    }
  }

  private async refreshSessionList(): Promise<void> {
    const items = await this.requireClient().sessionList()
    const seen = new Set(items.map((summary) => String(summary.sessionId)))
    for (const key of [...this.summaries.keys()]) if (!seen.has(key)) this.summaries.delete(key)
    for (const summary of items) {
      const id = String(summary.sessionId)
      const preset = summary.projections?.values.agentPreset ?? this.summaries.get(id)?.agentPreset
      this.summaries.set(id, typeof preset === 'string' ? { ...summary, agentPreset: preset } : summary)
    }
    this.fireChange()
  }


  /** Reasoning tiers resolved by the official catalog and LLM service.
   * Provider is matched first: distinct providers may expose the same model id
   * with different effort catalogs. Relay catalogs prefix ids, so the bare
   * suffix is matched too. */
  private reasoningEffortOptions(provider: string, model: string): readonly { readonly id: string }[] {
    const bare = model.split('/').pop() ?? model
    const efforts = this.models?.groups
      .find((group) => group.id === provider)
      ?.models.find((entry) => entry.id === model || entry.id.split('/').pop() === bare || entry.id === bare)
      ?.reasoning?.efforts
    if (efforts !== undefined && efforts.length > 0) return efforts
    return this.modelMetadata.get(`${provider}/${model}`)?.reasoning?.efforts ?? []
  }

  /** Task signals used when resolving an 'auto' effort; prompt-level overrides win. */
  private autoSignals(prompt?: PromptEffortSignals): AutoEffortSignals {
    return {
      promptTokens: prompt?.promptTokens ?? 0,
      attachmentCount: prompt?.attachmentCount ?? 0,
      imageCount: prompt?.imageCount ?? 0,
      // Only the currently loaded history page (max 80 messages) is available
      // here, so this heuristic is intentionally window-scoped.
      historyTurns: projectSessionStats(this.entries).turns,
    }
  }



  private sessionTitle(sessionId: string): string {
    const observed = this.observedTitles.get(sessionId)
    if (observed !== undefined) return observed.title
    const summary = this.summaries.get(sessionId)
    if (summary !== undefined) return sessionListItem(summary, this.labels).title
    return sessionId
  }

  private visibleSummaries(): SessionSummary[] {
    return this.orderedSummaries().filter((summary) => !this.archives.isArchived(String(summary.sessionId)) && this.inCurrentWorkspace(summary))
  }



  private sessionPreset(summary: SessionSummary | undefined): string | undefined {
    const active = summary && String(summary.sessionId) === this.activeSessionId ? this.projections.agentPreset : undefined
    const stored = summary?.projections?.values.agentPreset
    return typeof active === 'string' ? active : typeof stored === 'string' ? stored : summary?.agentPreset
  }

  /** Reads DSH 0.3's `agentPresetSelectable` projection (blank or unrecorded-preset sessions), falling back to `blank`. */
  private presetSelectable(summary: SessionSummary | undefined): boolean {
    if (summary === undefined) return false
    const active = String(summary.sessionId) === this.activeSessionId ? this.projections.agentPresetSelectable : undefined
    if (typeof active === 'boolean') return active
    const stored = summary.projections?.values.agentPresetSelectable
    if (typeof stored === 'boolean') return stored
    return summary.blank === true
  }

  private sessionListItemWithIsolation(summary: SessionSummary): SessionListItem {
    const native = sessionListItem(summary, this.labels)
    const id = String(summary.sessionId)
    const item = { ...native, title: this.observedTitles.get(id)?.title ?? native.title }
    const projected = summary.projections?.values.workingDirectory
    const cwd = this.effectiveCwds.get(id) ?? (typeof projected === 'string' ? projected : summary.cwd)
    const location = this.sessionLocations.get(cwd)
    const record = this.worktrees.recordFor(id)
    const original = this.projectCwds.get(id) ?? summary.cwd
    const projectPath = sessionProjectFolder(original, this.sessionLocations.get(original), record, record ? this.sessionLocations.get(record.repoRoot) : undefined)
    const managed = record !== undefined && sameWorkspacePath(record.worktreePath, location?.cwd ?? cwd)
    const current = this.currentWorkspaceCwds().some(root => sameWorkspacePath(projectPath, this.sessionLocations.get(root)?.cwd ?? root))
    const execution = this.execution.get(id)
    const archived = this.archives.isArchived(id)
    const management: SessionManagementView = {
      status: execution?.status ?? 'preview', projectCurrent: current, managedWorktree: managed, archived,
      editorContextAvailable: this.currentWorkspaceCwds().some(root => sameWorkspacePath(this.sessionLocations.get(root)?.cwd ?? root, location?.cwd ?? cwd)),
      canResume: summary.origin !== 'subagent' && current && location?.exists === true && !archived && execution?.status !== 'resuming',
      ...(location ? { location } : {}), ...(execution?.error ? { error: execution.error } : {}),
    }
    return { ...item, management, projectCurrent: current,
      ...(projectPath ? { projectPath, projectLabel: projectPath.replaceAll('\\', '/').split('/').filter(Boolean).pop() ?? projectPath } : {}),
      ...(location?.kind === 'worktree' ? { isolated: true } : {}),
      ...(location?.kind === 'directory' ? { shared: true } : {}),
    }
  }

  /** Reloads the agent preset roster, substituting localized copy for built-ins. */
  private async refreshPresets(): Promise<void> {
    const roster = await this.requireClient().agentPresetList()
    this.presets = roster.presets.map((preset) => localizedPresetDisplay(preset, (source) => vscode.l10n.t(source)))
    this.fireChange()
  }

  private orderedSummaries(): SessionSummary[] {
    return [...this.summaries.values()]
      // Blank (never-written) sessions are drafts, not history: they must not
      // appear in the history panel or be auto-resumed. They stay in `summaries`
      // so the composer can still use one it just created, and a blank draft is
      // dropped as soon as the user switches away or a real turn begins.
      .filter((summary) => !summary.blank)
      .sort((left, right) => {
        const leftRank = this.nativePinRank(String(left.sessionId))
        const rightRank = this.nativePinRank(String(right.sessionId))
        if (leftRank !== rightRank) return leftRank - rightRank
        const leftCurrent = this.inCurrentWorkspace(left)
        const rightCurrent = this.inCurrentWorkspace(right)
        if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1
        const leftOrder = this.workspaceSessionRank(String(left.sessionId))
        const rightOrder = this.workspaceSessionRank(String(right.sessionId))
        if (leftOrder !== rightOrder && (leftOrder <= this.workspaceSessionOrder.length || rightOrder <= this.workspaceSessionOrder.length)) {
          return leftOrder - rightOrder
        }
        return right.updatedAt - left.updatedAt
      })
  }

  /** Pinned sessions sort ahead of history in the native DSH order. */
  private nativePinRank(sessionId: string): number {
    const index = this.pinnedFromHost.indexOf(sessionId)
    return index < 0 ? this.pinnedFromHost.length + 1 : index
  }

  private workspaceSessionRank(sessionId: string): number {
    const index = this.workspaceSessionOrder.indexOf(sessionId)
    return index < 0 ? this.workspaceSessionOrder.length + 1 : index
  }

  /** The first workspace folder open in this window, or undefined when none is. */
  private currentWorkspaceCwd(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  }

  /** Every workspace folder open in this window (multi-root aware). */
  private currentWorkspaceCwds(): readonly string[] {
    return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath)
  }

  /**
   * Whether a session belongs to a project currently open in this window.
   * A session in `<repo>/.dsh-worktrees/<id>` belongs to `<repo>` even when
   * this extension has no local worktree record for it (for example a session
   * created by the official DSH backend). With no workspace folder open there
   * is no project to scope by, so nothing is listed; the all-projects view in
   * the history panel is the explicit way to browse everything.
   */
  private inCurrentWorkspace(summary: SessionSummary): boolean {
    return this.sessionListItemWithIsolation(summary).projectCurrent === true
  }

  selectionToken(): { sessionId: string; generation: number } {
    return { sessionId: this.requireActiveSession(), generation: this.selectionGeneration }
  }

  assertSelection(token: { sessionId: string; generation: number }): void {
    if (!this.isCurrentSelection(token.sessionId, token.generation)) throw new Error(vscode.l10n.t('The selected session changed. Please send again.'))
  }

  private isCurrentSelection(sessionId: string, generation: number): boolean {
    return this.activeSessionId === sessionId && this.selectionGeneration === generation
  }

  private async commandsFor(sessionId: string): Promise<readonly CommandEntry[]> {
    if (this.execution.get(sessionId)?.status !== 'ready') return []
    const client = this.requireClient()
    return projectionCommands(await client.listCommands(sessionId), this.labels)
  }

  private logOptionalCatalogFailure(name: string, cause: unknown): void {
    this.output.appendLine(vscode.l10n.t('[gateway] Failed to load the {0} catalog: {1}', name, errorMessage(cause)))
  }

  private async applyPermission(value: PermissionPresetId, persist: boolean): Promise<void> {
    await this.executeHostCommand(`/permission ${value}`)
    this.commitPermissionProjection(value)
    if (persist) await this.configuration.setPermissionModeIfKnown(value)
    this.fireChange()
  }

  /** Keeps the selector deterministic even before the projection push arrives. */
  private commitPermissionProjection(value: PermissionPresetId): void {
    const current = projectionPermissions(this.projections.permissions)
    if (current === undefined || !current.options.some((option) => option.value === value)) return
    this.projections.permissions = { ...current, currentValue: value }
  }

  private isRegisteredHostCommand(line: string): boolean {
    const name = /^\/([^\s/]+)/u.exec(line)?.[1]
    return name !== undefined && this.commands.some((command) => command.kind === 'host' && command.name === name)
  }

  private async executeHostCommand(line: string): Promise<void> {
    const commandTarget = this.selectionToken()
    await this.assertSessionWritable()
    if (this.subagentAddress !== undefined) throw new Error(vscode.l10n.t('Sub-agents do not support host slash commands.'))
    const client = this.requireClient()
    if (!(client instanceof NodeGatewayClient)) throw new Error(vscode.l10n.t('The current Gateway does not support host slash commands.'))
    this.assertSelection(commandTarget)
    const execution = await client.executeCommand(commandTarget.sessionId, line)
    if (execution === undefined) throw new Error(vscode.l10n.t('Harness did not recognize command: {0}', line))
    if (execution.result?.kind === 'error') throw new Error(execution.result.text ?? vscode.l10n.t('Command failed: {0}', line))
  }

  private applyTitleProjection(sessionId: string, title: string | undefined, asOfSeq = -1, logBacked = false): void {
    if (title === undefined) return
    const prior = this.observedTitles.get(sessionId)
    if (prior && (prior.asOfSeq > asOfSeq || (prior.asOfSeq === asOfSeq && prior.logBacked && !logBacked))) return
    const summary = this.summaries.get(sessionId)
    if (summary === undefined) return
    this.observedTitles.set(sessionId, { title, asOfSeq, logBacked })
    const existing = summary.projections
    const projections: SessionSummary['projections'] = existing === undefined
      ? { kind: 'sequenced', asOfSeq: -1, values: { title } }
      : { ...existing, values: { ...(existing.values as Record<string, unknown>), title } }
    this.summaries.set(sessionId, { ...summary, projections })
  }

  /**
   * Names a session from its first human message. Harness never projects a
   * title on its own, so every conversation would otherwise show the fallback
   * folder name in the history list. Only the first user message counts: once
   * a session has been auto-named it is left alone, so a manual rename is
   * never overwritten by a later message.
   */
  private async respondToInteraction(key: string, kind: PendingInteraction['kind'], outcome: RemoteEventOutcome): Promise<void> {
    const pending = this.interactions.beginResponse(key, kind)
    if (pending === undefined) {
      throw new Error(kind === 'approval'
        ? vscode.l10n.t('This approval request is no longer active.')
        : vscode.l10n.t('This question is no longer active.'))
    }
    let succeeded = false
    try {
      await this.requireClient().resolveRemoteEvent(pending.clientId, pending.eventId, outcome)
      succeeded = true
    } finally {
      this.interactions.finishResponse(pending, succeeded)
      this.fireChange()
    }
  }

  private markConnected(): void {
    // During initial bootstrap, both sockets open before the selected cold
    // session has finished resuming and loading its command catalog. Keep the
    // composer gated until start() commits the complete baseline.
    if (this.phase !== 'starting') this.phase = 'connected'
    this.error = undefined
    this.fireChange()
  }

  private async waitToReconnect(signal: AbortSignal): Promise<void> {
    this.phase = 'reconnecting'
    this.fireChange()
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 800)
      signal.addEventListener('abort', () => {
        clearTimeout(timeout)
        resolve()
      }, { once: true })
    })
    if (!signal.aborted) {
      await this.refreshSessionList().catch((cause: unknown) => {
        this.output.appendLine(vscode.l10n.t('[gateway] Failed to refresh the reconnect baseline: {0}', errorMessage(cause)))
      })
      await this.repairHistory()
    }
  }

  private requireClient(): NodeGatewayClient {
    if (this.client === undefined) throw new Error(vscode.l10n.t('Harness Gateway is not connected.'))
    return this.client
  }

  private requireActiveSession(): string {
    if (this.activeSessionId === undefined) throw new Error(vscode.l10n.t('Create or select a session first.'))
    return this.activeSessionId
  }

  private disconnect(): void {
    this.selectionGeneration += 1
    this.completions.clear()
    this.streamAbort?.abort()
    this.streamAbort = undefined
    this.searchAbort?.abort()
    this.searchAbort = undefined
    this.jobOutput.stop()
    this.interactions.disconnect()
    // Abort in-flight unary calls before replacing the client. Otherwise a
    // timed-out baseline can finish later and start streams on the next
    // connection after the user retries.
    this.client?.abortPendingRequests?.()
    this.client = undefined
    this.officialChanges.clear()
    this.execution.clear()
    this.effectiveCwds.clear()
    this.projectCwds.clear()
    this.observedTitles.clear()
    this.modelMetadata.clear()
    this.pinnedFromHost = []
    this.workspaceSessionOrder = []
    this.workspaceOrderOwner = undefined
    this.legacyPinMigrationStarted = false
    this.connectionSettings.disconnect()
    this.phase = 'idle'
    // A new connection must re-establish the official archive baseline: bump
    // the revision so any in-flight workspace.list response is discarded, and
    // clear the flag so an empty archivedIds is not treated as authoritative.
    this.archives.markDisconnected()
    this.fireChange()
  }

  private loadOfficialChanges(): void {
    const sessionId = this.activeSessionId
    const client = this.client
    if (!sessionId || !client) return
    const last = this.entries.at(-1)
    const lastSeq = last?.event.seq ?? -1
    const scan = this.officialScan
    if (scan?.sessionId === sessionId && scan.length === this.entries.length && scan.lastSeq === lastSeq) return
    this.officialScan = { sessionId, length: this.entries.length, lastSeq }
    const latest = new Map<number, number>()
    for (const { event } of this.entries) {
      if (event.type === 'workspace/changes') latest.set(event.data.turn, event.seq)
    }
    for (const seq of latest.values()) this.officialChanges.load(sessionId, seq, () => client.changesSummary(sessionId, seq))
  }

  /**
   * Projects the open transcript. Durable history is rescanned only when the
   * log changes; assistant-stream frames reuse that cache and rebuild just the
   * live partial so long sessions stay responsive while text is streaming.
   */
  private projectActiveConversation(historyDirty: boolean): ConversationProjection {
    const live = this.assistantStream.entries()
    const durableKey = {
      length: this.entries.length,
      lastSeq: this.entries.at(-1)?.event.seq ?? -1,
    }
    const durableChanged = historyDirty
      || this.durableProjectionCache === undefined
      || this.durableProjectionKey === undefined
      || this.durableProjectionKey.length !== durableKey.length
      || this.durableProjectionKey.lastSeq !== durableKey.lastSeq
    if (durableChanged) {
      this.durableProjectionCache = projectConversation(presentationHistory(this.entries), this.labels)
      this.durableProjectionKey = durableKey
      this.projectedConversationCache = live.length === 0
        ? this.durableProjectionCache
        : mergeLiveConversationProjection(this.durableProjectionCache, live, this.labels)
      this.historyProjectionDirty = false
      this.streamProjectionDirty = false
      return this.projectedConversationCache
    }
    if (this.streamProjectionDirty || this.projectedConversationCache === undefined) {
      this.projectedConversationCache = mergeLiveConversationProjection(this.durableProjectionCache!, live, this.labels)
      this.streamProjectionDirty = false
    }
    return this.projectedConversationCache
  }

  /** Reuses change cards and stats while the active log and native summaries stay put. */
  private logViews(messages: ConversationProjection['messages'], historyDirty: boolean): {
    changes: ReturnType<typeof projectSessionChanges>
    turnChanges: ReturnType<typeof projectTurnChanges>
    stats: SessionStatsView | undefined
  } {
    const sessionId = this.activeSessionId
    const changesRevision = this.officialChanges.revision
    const cached = this.logViewCache
    if (cached !== undefined && !historyDirty && cached.sessionId === sessionId && cached.changesRevision === changesRevision) {
      return cached
    }
    const official = this.officialChanges.get(sessionId ?? '') ?? new Map()
    const next = {
      sessionId,
      changesRevision,
      changes: projectSessionChanges(this.entries, official),
      turnChanges: projectTurnChanges(this.entries, messages, official),
      stats: projectionSessionStats(this.projections.sessionStats) ?? projectSessionStats(this.entries),
    }
    this.logViewCache = next
    return next
  }

  /** Reuses the model picker rows while the catalog object and metadata revision stay put. */
  private modelCatalog(): NonNullable<HarnessWorkbenchState['active']>['models'] {
    const models = this.models
    if (models === undefined) return []
    const cached = this.modelCatalogCache
    if (cached?.models === models && cached.revision === this.modelMetadataRevision) return cached.value
    const value = models.groups.flatMap((group) => group.models.map((model) => {
      const resolvedContext = this.resolvedContextWindow(group.id, model.id)
      return {
        provider: group.id,
        providerName: group.name,
        id: model.id,
        name: model.name,
        ...(model.description === undefined ? {} : { description: model.description }),
        reasoning: model.reasoning?.efforts ?? [],
        inputModalities: this.modelMetadata.get(`${group.id}/${model.id}`)?.inputModalities ?? [],
        ...(resolvedContext === undefined ? {} : { contextWindow: resolvedContext }),
      }
    }))
    this.modelCatalogCache = { models, revision: this.modelMetadataRevision, value }
    return value
  }

  private fireChange(): void {
    this.loadOfficialChanges()
    if (this.publishScheduled) return
    this.publishScheduled = true
    setTimeout(() => {
      this.publishScheduled = false
      this.changeEmitter.fire()
    }, 16)
  }
}
/** Error-code extractor for steer fallbacks (RemoteError leaf fields). */
function codeOf(cause: unknown): { readonly code?: string; readonly message?: string } {
  const record = typeof cause === 'object' && cause !== null ? cause as Record<string, unknown> : undefined
  const code = typeof record?.code === 'string' ? record.code : undefined
  const message = typeof record?.message === 'string'
    ? record.message
    : cause instanceof Error ? cause.message : String(cause)
  return { ...(code === undefined ? {} : { code }), message }
}

/** Mints a client-side prompt correlation id (branded at the RPC edge). */
function newPromptRequestId(): DshSessionRequestId {
  return `vr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` as unknown as DshSessionRequestId
}

const START_BASELINE_TIMEOUT_S = 45
