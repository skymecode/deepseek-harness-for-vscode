import type { HistorySourceView } from './history-source.js'
import type { SessionManagementView } from './session-management.js'
import type { JobOutputView } from '../gateway/job-output-observer.js'
import type { HistoryEntry, JobView, SessionSummary, SkillEntry } from '../gateway/gateway-wire.js'
import type { AgentPresetRow as AgentPresetEntry } from '@deepseek-ai/dsh-agent-preset-registry/types'
import type { ModelReasoningEffort } from '@deepseek-ai/dsh-api-settings-controller/types'
import type {} from '@deepseek-ai/dsh-commands/types'
import type {} from '@deepseek-ai/dsh-tool-todo'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import type { ContextPressureView } from './context-pressure.js'
import type { EffortIntent } from './session-effort.js'
import type { SessionChangesView } from './session-changes.js'
import type { TurnChangesView } from './turn-changes.js'
export type { TurnChangesView } from './turn-changes.js'
import type { SessionMeta } from './session-meta.js'
import type { SessionStatsView } from './session-stats.js'
import { projectTurnDurations, type TurnDurationView } from './turn-duration.js'
import { projectContextSource, type ContextNoticeView, type ContextSourceView } from './transcript-context.js'
import { projectTurnActivityScope, type TurnActivityScope } from './turn-activity.js'

export type ConnectionPhase = 'idle' | 'starting' | 'connected' | 'reconnecting' | 'error'

export interface SessionListItem {
  readonly management?: SessionManagementView
  readonly id: string
  readonly title: string
  readonly cwd?: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly agentPreset?: string
  readonly meta?: SessionMeta
  /** Whether this session runs in its own git worktree (plan A2 isolation). */
  readonly isolated?: boolean
  /**
   * Whether this session runs directly in the shared workspace folder with no
   * git worktree isolation (git missing, non-git workspace, detached HEAD, or
   * a worktree that failed to be created). Other shared sessions see and can
   * edit the same code; only isolated sessions are fenced apart.
   */
  readonly shared?: boolean
  /** Repository/project root this session belongs to (worktrees map to it). */
  readonly projectPath?: string
  /** Basename of {@link projectPath}, shown on rows from another project. */
  readonly projectLabel?: string
  /** Whether this session belongs to a workspace folder open in this window. */
  readonly projectCurrent?: boolean
}

export interface ChatBlock {
  readonly kind: 'text' | 'reasoning' | 'image'
  readonly text: string
  /** Present only while the runtime is still emitting deltas for this block. */
  readonly streaming?: boolean
  /** Wall-clock timing derived from chunk events; only reasoning blocks carry it. */
  readonly duration?: TurnDurationView
  /** Reasoning tokens reported by the adapter for the step; only reasoning blocks carry it. */
  readonly reasoningTokens?: number
}

export interface ChatItem {
  readonly id: string
  /** Native user source.rpcId, used to replace the exact local submission echo. */
  readonly promptRequestId?: string
  /** Runtime turn identity, including tools and terminal notices. */
  readonly turn?: number
  readonly seq: number
  readonly time: number
  readonly kind: 'message' | 'context' | 'tool' | 'notice'
  readonly role?: 'user' | 'assistant'
  readonly title?: string
  readonly status?: 'running' | 'success' | 'error' | 'info'
  readonly blocks?: readonly ChatBlock[]
  readonly detail?: string
  /** Producer-declared semantics for internal context and concise UI notices. */
  readonly contextSource?: ContextSourceView
  readonly contextNotice?: ContextNoticeView
  /** Tool result text; present on a merged tool item once its result arrives. */
  readonly result?: string
  /**
   * Stable streaming identity `<turn>:<step>` for assistant messages: shared
   * by the running partial bubble and the finalized message that replaces it,
   * so the webview can carry per-block UI state (reasoning expansion) across
   * the id handoff. Absent on non-streamed items.
   */
  readonly streamKey?: string
  /**
   * Turn timing, attached to the turn's last assistant message so the
   * cumulative "worked for" counter lives at the bottom of the turn; tool
   * cards intentionally carry no timer of their own (Claude Code style).
   */
  readonly workDuration?: TurnDurationView
}

export interface PendingApprovalView {
  readonly key: string
  readonly toolName: string
  readonly reason?: string
}

export interface QuestionOptionView {
  readonly label: string
  readonly description?: string
}

export type QuestionIntentView =
  | {
      readonly kind: 'approval'
      readonly approve: string
      readonly reject: string
      readonly remember?: { readonly approve: string; readonly reject: string }
      readonly subject?: { readonly name: string; readonly icon?: string }
      readonly display?: {
        readonly question: Readonly<Record<string, string>>
        readonly detail?: Readonly<Record<string, string>>
        readonly approve?: Readonly<Record<string, string>>
      }
    }
  | {
      readonly kind: 'plan-review'
      readonly approve: string
    }

export interface PendingQuestionView {
  readonly key: string
  readonly questions: readonly {
    readonly id: string
    readonly question: string
    readonly header?: string
    readonly detail?: string
    readonly options: readonly QuestionOptionView[]
    readonly multiSelect: boolean
    readonly intent?: QuestionIntentView
  }[]
}

export interface ModelView {
  readonly provider: string
  /** Provider display name, e.g. "DeepSeek + 自动识图". */
  readonly providerName: string
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning: readonly ModelReasoningEffort[]
  /** The model's effective context window (tokens), when known. */
  readonly contextWindow?: number
  readonly inputModalities?: readonly string[]
}

export interface ActiveSessionView {
  readonly management?: SessionManagementView
  readonly id: string
  readonly title: string
  readonly running: boolean
  readonly blank: boolean
  /** Whether the session's preset may still be changed (blank or unrecorded preset). */
  readonly presetSelectable?: boolean
  /** Whether this session is fenced in a dedicated Git worktree. */
  readonly isolated?: boolean
  /** Whether this session shares the current workspace directly. */
  readonly shared?: boolean
  readonly agentPreset?: string
  readonly hasMore: boolean
  readonly model?: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
  readonly models: readonly ModelView[]
  readonly messages: readonly ChatItem[]
  readonly todos: readonly { readonly content: string; readonly status: string }[]
  readonly skills: readonly SkillEntry[]
  readonly jobs: readonly JobDisplayView[]
  readonly schedules?: readonly ScheduleDisplayView[]
  readonly queue: readonly QueuedPromptView[]
  readonly approvals: readonly PendingApprovalView[]
  readonly questions: readonly PendingQuestionView[]
  readonly subagentCount: number
  readonly subagents: readonly SubagentView[]
  readonly parentSessionId?: string
  readonly subagentMode?: 'one-shot' | 'continuable' | 'unknown'
  readonly permissions?: PermissionView
  readonly commands?: readonly CommandEntry[]
  readonly plan?: { readonly active: boolean; readonly pending: boolean }
  readonly goal?: GoalView
  readonly tokenUsage?: TokenUsageView
  readonly contextPressure?: ContextPressureView
  readonly changes?: SessionChangesView
  /** Per-turn edited-file cards kept with the transcript (see TurnChangesView). */
  readonly turnChanges?: readonly TurnChangesView[]
  readonly stats?: SessionStatsView
  readonly effortIntent?: EffortIntent
  /** Live model-request retry (dsh-llm-retry); visible while the turn is in flight. */
  readonly retry?: ModelRetryView
  /** Latest runtime turn, independent of queued prompts and delayed running flags. */
  readonly turnActivity?: TurnActivityScope
}

/** Durable native DSH schedule projection rendered by the workbench. */
export interface ScheduleDisplayView {
  readonly id: string
  readonly kind: 'after' | 'at' | 'every'
  readonly prompt: string
  readonly scheduledAt: string
  readonly state?: 'scheduled' | 'overdue'
  readonly intervalSeconds?: number
}

/** Native background-job row plus output retained by the local observer. */
export type JobDisplayView = JobView & Partial<JobOutputView>

export function projectionSchedules(value: unknown): readonly ScheduleDisplayView[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.prompt !== 'string'
      || (entry.kind !== 'after' && entry.kind !== 'at' && entry.kind !== 'every')
      || typeof entry.scheduledAt !== 'string') return []
    return [{
      id: entry.id,
      kind: entry.kind,
      prompt: entry.prompt,
      scheduledAt: entry.scheduledAt,
      ...(entry.state === 'scheduled' || entry.state === 'overdue' ? { state: entry.state } : {}),
      ...(typeof entry.everySeconds === 'number' ? { intervalSeconds: entry.everySeconds } : {}),
    }]
  })
}

/**
 * One provider-routed model-request retry, projected from the `llm/retry` /
 * `llm/retry-started` events emitted by `dsh-llm-retry`. A retry is shown
 * while the turn is still running and is cleared the moment the model resumes
 * producing (assistant chunk/message or tool call) or the turn ends.
 */
export interface ModelRetryView {
  readonly provider: string
  readonly mode: 'normal' | 'always'
  /** 1-based retry attempt number for this step's retry chain. */
  readonly attempt: number
  /** Finite budget in normal mode; absent in always mode (unbounded). */
  readonly maxRetries?: number
  /** Normalized failure code (TIMEOUT / TRANSPORT / SERVER / RATE_LIMIT / ...). */
  readonly code?: string
  readonly message?: string
  /** Scheduled wait before this attempt, when known. */
  readonly delayMs?: number
  /** Whether the wait has finished and the retried request is in flight. */
  readonly started: boolean
}

/**
 * One still-pending composer prompt. Queued items are not durable session
 * events — the authoritative `session/queue` snapshot drives this list, and
 * `placement` decides where each item renders (QueueDock vs conversation tail).
 */
export interface QueuedPromptView {
  readonly id: string
  readonly placement: 'queued' | 'steering' | 'context'
  readonly text: string
  readonly hasMedia: boolean
}

export type SubagentView = {
  readonly kind: 'child'
  readonly id: string
  readonly activity: 'running' | 'inactive'
  readonly hasChildren: boolean
  readonly mode: 'one-shot' | 'continuable' | 'external'
  readonly label?: string
} | {
  readonly kind: 'diagnostic'
  readonly id: string
  readonly reason: string
}

export interface PermissionView {
  readonly currentValue: string
  readonly options: readonly { readonly value: string; readonly name: string; readonly description?: string }[]
}

/**
 * A slash-command entry shown in the composer menu. `host` commands are
 * registered by the Harness runtime (`/compact`, `/plan`, …) and execute when
 * the composed line is sent; `extension` commands are handled locally by this
 * extension (model / reasoning / preset pickers).
 */
export interface CommandEntry {
  readonly name: string
  readonly description: string
  readonly input?: { readonly hint: string }
  readonly kind: 'host' | 'extension'
}

export interface WorkbenchLabels {
  readonly commandModel: string
  readonly commandReasoning: string
  readonly commandPreset: string
  readonly commandMcp: string
  readonly newConversation: string
  readonly toolResult: string
  readonly slashCommand: string
  readonly imageAttachment: string
  readonly completed: string
  readonly session: string
  readonly context: string
  readonly generationStopped: string
  readonly outputLimitReached: string
  readonly taskBlocked: string
  readonly turnFailed: string
}

export const ENGLISH_WORKBENCH_LABELS: WorkbenchLabels = {
  commandModel: 'Switch the current session model (Flash / Pro)',
  commandReasoning: 'Switch reasoning effort (off / low / high / max)',
  commandPreset: 'Switch Agent Preset (standard / code / minimal / cordis)',
  commandMcp: 'View and manage MCP servers and registered tools',
  newConversation: 'New conversation',
  toolResult: 'Tool result',
  slashCommand: 'Slash command',
  imageAttachment: '[Image attachment]',
  completed: 'Completed',
  session: 'Session',
  context: 'Context',
  generationStopped: 'Generation stopped',
  outputLimitReached: 'Output limit reached',
  taskBlocked: 'Task blocked',
  turnFailed: 'Turn failed',
}

/** Extension-owned slash commands, appended after the runtime's host list. */
export const EXTENSION_COMMANDS: readonly CommandEntry[] = extensionCommands(ENGLISH_WORKBENCH_LABELS)

/** Projects the runtime `commands/list` payload into menu entries plus the local extensions. */
export function projectionCommands(value: unknown, labels = ENGLISH_WORKBENCH_LABELS): readonly CommandEntry[] {
  const hosts: CommandEntry[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item) || typeof item.name !== 'string' || typeof item.description !== 'string'
        || item.description.trim() === '') continue
      const input = isRecord(item.input) && typeof item.input.hint === 'string' && item.input.hint.trim() !== ''
        ? { hint: item.input.hint }
        : undefined
      hosts.push({ name: item.name, description: item.description, ...(input === undefined ? {} : { input }), kind: 'host' })
    }
  }
  hosts.sort((left, right) => left.name < right.name ? -1 : 1)
  return [...hosts, ...extensionCommands(labels)]
}

function extensionCommands(labels: WorkbenchLabels): readonly CommandEntry[] {
  return [
    { name: 'model', description: labels.commandModel, kind: 'extension' },
    { name: 'reasoning', description: labels.commandReasoning, kind: 'extension' },
    { name: 'preset', description: labels.commandPreset, kind: 'extension' },
    { name: 'mcp', description: labels.commandMcp, kind: 'extension' },
  ]
}

/** Extension slash commands handled locally instead of being sent to the model. */
export const EXTENSION_SLASH_COMMANDS = ['model', 'reasoning', 'preset', 'mcp'] as const
export type ExtensionSlashCommand = (typeof EXTENSION_SLASH_COMMANDS)[number]

/** Returns the extension slash command name when the whole composer line is one of them. */
export function matchExtensionSlashCommand(text: string): ExtensionSlashCommand | undefined {
  const match = /^\/([a-zA-Z0-9_-]+)\s*$/u.exec(text.trim())
  const name = match?.[1]
  if (name === undefined) return undefined
  return (EXTENSION_SLASH_COMMANDS as readonly string[]).includes(name) ? name as ExtensionSlashCommand : undefined
}

export interface TokenUsageView {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/** Lifts a raw `llm/retry` (or `llm/retry-started`) payload into a view. */
function projectRetryView(value: unknown, fromStarted: boolean): ModelRetryView {
  if (!isRecord(value)) {
    return fromStarted
      ? { provider: '', mode: 'normal', attempt: 1, started: true }
      : { provider: '', mode: 'normal', attempt: 1, started: false }
  }
  const provider = typeof value.provider === 'string' ? value.provider : ''
  const mode = value.mode === 'always' ? 'always' : 'normal'
  const attempt = typeof value.retry === 'number' && Number.isSafeInteger(value.retry) && value.retry > 0 ? value.retry : 1
  const maxRetries = mode === 'normal' && typeof value.maxRetries === 'number' && Number.isSafeInteger(value.maxRetries)
    ? value.maxRetries
    : undefined
  const delayMs = typeof value.delayMs === 'number' && Number.isFinite(value.delayMs) && value.delayMs > 0
    ? value.delayMs
    : undefined
  const failure = isRecord(value.failure) ? value.failure : undefined
  const code = typeof failure?.code === 'string' && failure.code.trim() !== '' ? failure.code : undefined
  const message = typeof failure?.message === 'string' && failure.message.trim() !== '' ? failure.message : undefined
  return {
    provider,
    mode,
    attempt,
    ...(maxRetries === undefined ? {} : { maxRetries }),
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
    ...(delayMs === undefined ? {} : { delayMs }),
    started: fromStarted,
  }
}

/** Projects the harness `tokenUsage` session projection (0 when absent). */
export function projectionTokenUsage(value: unknown): TokenUsageView | undefined {
  if (!isRecord(value)) return undefined
  const uncachedInputTokens = value.uncachedInputTokens
  const outputTokens = value.outputTokens
  const cacheReadTokens = value.cacheReadTokens
  const cacheWriteTokens = value.cacheWriteTokens
  if (!isTokenCount(uncachedInputTokens) || !isTokenCount(outputTokens)
    || !isTokenCount(cacheReadTokens) || !isTokenCount(cacheWriteTokens)) return undefined
  return { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export interface GoalView {
  readonly id: string
  readonly revision: number
  readonly objective: string
  readonly phase: 'active' | 'paused' | 'blocked' | 'complete'
  readonly maxGoalRounds: number
  readonly roundsStarted: number
  readonly blockedReason?: string
}

export interface HarnessWorkbenchState {
  readonly historySource?: HistorySourceView
  readonly phase: ConnectionPhase
  readonly error?: string
  readonly hasApiKey: boolean
  readonly sessions: readonly SessionListItem[]
  readonly archivedSessions: readonly SessionListItem[]
  readonly active?: ActiveSessionView
  readonly presets: readonly AgentPresetEntry[]
}

/** Converts a Host summary to the small, stable DTO sent into the webview. */
export function sessionListItem(summary: SessionSummary, labels = ENGLISH_WORKBENCH_LABELS): SessionListItem {
  const title = projectionTitle(summary.projections?.values)
  return {
    id: String(summary.sessionId),
    title: title ?? (summary.blank ? labels.newConversation : fallbackTitle(summary, labels)),
    ...(summary.cwd === undefined ? {} : { cwd: summary.cwd }),
    updatedAt: summary.updatedAt,
    running: summary.running,
    blank: summary.blank,
    ...(summary.agentPreset === undefined ? {} : { agentPreset: summary.agentPreset }),
  }
}

export function projectionTitle(values: unknown): string | undefined {
  if (!isRecord(values)) return undefined
  const title = values.title
  return typeof title === 'string' && title.trim() !== '' ? title : undefined
}

export function projectionPermissions(value: unknown): PermissionView | undefined {
  if (!isRecord(value) || typeof value.currentValue !== 'string' || !Array.isArray(value.options)) return undefined
  const options = value.options.flatMap((option) => {
    if (!isRecord(option) || typeof option.value !== 'string' || typeof option.name !== 'string') return []
    return [{
      value: option.value,
      name: option.name,
      ...(typeof option.description === 'string' ? { description: option.description } : {}),
    }]
  })
  return { currentValue: value.currentValue, options }
}

export function projectionPlan(value: unknown): { readonly active: boolean; readonly pending: boolean } | undefined {
  if (!isRecord(value) || typeof value.active !== 'boolean' || typeof value.pending !== 'boolean') return undefined
  return { active: value.active, pending: value.pending }
}

export function projectionGoal(value: unknown): GoalView | undefined {
  if (!isRecord(value) || !isRecord(value.goal)) return undefined
  const goal = value.goal
  if (typeof goal.id !== 'string' || typeof goal.revision !== 'number' || typeof goal.objective !== 'string'
    || !isGoalPhase(goal.phase) || typeof goal.maxGoalRounds !== 'number') return undefined
  const blockedReason = isRecord(goal.blockedReason) && typeof goal.blockedReason.message === 'string'
    ? goal.blockedReason.message
    : undefined
  return {
    id: goal.id,
    revision: goal.revision,
    objective: goal.objective,
    phase: goal.phase,
    maxGoalRounds: goal.maxGoalRounds,
    roundsStarted: typeof value.roundsStarted === 'number' ? value.roundsStarted : 0,
    ...(blockedReason === undefined ? {} : { blockedReason }),
  }
}

/**
 * Projects the append-only Harness event log into a native chat transcript.
 * Raw events remain the source of truth; this function is intentionally pure.
 */
export function projectConversation(entries: readonly HistoryEntry[], labels = ENGLISH_WORKBENCH_LABELS): {
  readonly messages: ChatItem[]
  readonly todos: { readonly content: string; readonly status: string }[]
  readonly retry?: ModelRetryView
  readonly turnActivity?: TurnActivityScope
} {
  const messages: ChatItem[] = []
  const messageTurns = new Map<string, number>()
  const addMessage = (message: ChatItem, turn?: number): void => {
    messages.push(turn === undefined ? message : { ...message, turn })
    if (turn !== undefined) messageTurns.set(message.id, turn)
  }
  const finalSteps = new Set<string>()
  const blockTimes = new Map<string, Map<number, TurnDurationView>>()
  const stepUsage = new Map<string, { readonly reasoningTokens?: number }>()
  const partials = new Map<string, PartialBlocks>()
  // (turn, step) of the newest streamed step: any partial at or below it is
  // provably stale once a different step streamed later (see the partial
  // emission loop at the end of this function).
  const newestStep = { turn: -1, step: -1 }
  const commandRuns = new Map<string, {
    readonly seq: number
    readonly time: number
    readonly name: string
    readonly args?: string
  }>()
  const commandDones = new Map<string, {
    readonly seq: number
    readonly time: number
    readonly kind: 'success' | 'error'
    readonly text?: string
  }>()
  let todos: { readonly content: string; readonly status: string }[] = []

  for (const { event } of entries) {
    if (event.type === 'assistant/message') {
      finalSteps.add(stepKey(event.data.turn, event.data.step))
      if (event.data.usage !== undefined) stepUsage.set(stepKey(event.data.turn, event.data.step), event.data.usage)
    } else if (event.type === 'assistant/chunk') {
      // Track per-block wall-clock times for every chunk, including chunks of
      // steps later replaced by a finalized assistant message, and capture the
      // streamed usage record (adapter-reported reasoning tokens) per step.
      const chunk = event.data.chunk
      const key = stepKey(event.data.turn, event.data.step)
      const turn = event.data.turn
      const step = event.data.step
      if (turn > newestStep.turn || (turn === newestStep.turn && step > newestStep.step)) {
        newestStep.turn = turn
        newestStep.step = step
      }
      if (chunk.type === 'usage') {
        stepUsage.set(key, chunk.usage)
      } else if ('index' in chunk && typeof chunk.index === 'number') {
        const times = blockTimes.get(key) ?? new Map<number, TurnDurationView>()
        blockTimes.set(key, times)
        if (chunk.type === 'block-end') {
          times.set(chunk.index, { startedAt: times.get(chunk.index)?.startedAt ?? event.time, endedAt: event.time })
        } else if (!times.has(chunk.index)) {
          times.set(chunk.index, { startedAt: event.time })
        }
      }
    } else if (event.type === 'command/run') {
      commandRuns.set(String(event.data.commandId), {
        seq: event.seq,
        time: event.time,
        name: event.data.name,
        ...(event.data.args === undefined ? {} : { args: event.data.args }),
      })
    } else if (event.type === 'command/done') {
      commandDones.set(String(event.data.commandId), {
        seq: event.seq,
        time: event.time,
        kind: event.data.kind,
        ...(event.data.text === undefined ? {} : { text: event.data.text }),
      })
    }
  }

  // Project the newest live model-request retry chain. It is cleared as soon
  // as the model resumes producing (assistant chunk / message, tool call) or
  // the turn settles, so the reader only sees it while recovery is actually
  // in flight — the final failure itself surfaces as the turn/end notice.
  let retry: ModelRetryView | undefined
  const hasResumption = (event: { readonly type: string }): boolean =>
    event.type === 'assistant/chunk' || event.type === 'assistant/message'
    || event.type === 'tool/call' || event.type === 'turn/end'
  for (const { event } of entries) {
    const type = (event as { readonly type: string }).type
    if (type !== 'llm/retry' && type !== 'llm/retry-started') {
      if (hasResumption(event as { readonly type: string })) retry = undefined
      continue
    }
    if (type === 'llm/retry') retry = projectRetryView((event as { readonly data: unknown }).data, false)
    else retry = { ...(retry ?? projectRetryView((event as { readonly data: unknown }).data, true)), started: true }
  }

  for (const { event } of entries) {
    switch (event.type) {
      case 'system/message': {
        // V3/V4 persists system prompts as surface messages. Keep every snapshot
        // inspectable, including replacements, without presenting it as a reply.
        const message = event.data.message
        addMessage({
          id: `event-${event.seq}`,
          seq: event.seq,
          time: event.time,
          kind: 'context',
          title: labels.context,
          contextSource: { ...projectContextSource(message.source), form: 'instructions' },
          blocks: projectBlocks(message.content, labels),
        }, event.data.turn)
        break
      }
      case 'user/message': {
        if (isReplacement(event.surfaceOp)) break
        const source = event.data.source
        const human = source.kind === 'user'
        addMessage({
          id: `event-${event.seq}`,
          seq: event.seq,
          time: event.time,
          kind: human ? 'message' : 'context',
          role: 'user',
          ...(human && 'rpcId' in source && typeof source.rpcId === 'string' ? { promptRequestId: source.rpcId } : {}),
          ...(!human ? { title: contextTitle(source, labels), contextSource: projectContextSource(source) } : {}),
          blocks: projectBlocks(event.data.content, labels),
        })
        break
      }
      case 'assistant/chunk': {
        const key = stepKey(event.data.turn, event.data.step)
        if (finalSteps.has(key)) break
        const partial = partials.get(key) ?? new PartialBlocks(event.seq, event.time, labels)
        partial.push(event.data.chunk, event.time)
        partials.set(key, partial)
        break
      }
      case 'assistant/message': {
        if (isReplacement(event.surfaceOp)) break
        const key = stepKey(event.data.turn, event.data.step)
        const times = blockTimes.get(key)
        const usage = stepUsage.get(key)
        const blocks = projectTimedBlocks(event.data.message.content, times, usage, labels)
        if (blocks.length > 0) {
          addMessage({
            id: `event-${event.seq}`,
            seq: event.seq,
            time: event.time,
            kind: 'message',
            role: 'assistant',
            streamKey: key,
            blocks,
          }, event.data.turn)
        }
        break
      }
      case 'deliverables/presented': {
        addMessage({
          id: `event-${event.seq}`, seq: event.seq, time: event.time,
          kind: 'message', role: 'assistant',
          blocks: event.data.files.map((file) => ({
            kind: 'text',
            text: `[${file.path.replace(/[[\]\\]/g, '\\$&')}](<${encodeURI(file.path).replace(/[<>]/g, (c) => encodeURIComponent(c))}>)${file.description ? `\n${file.description}` : ''}`,
          })),
        }, event.data.turn)
        break
      }
      case 'tool/call': {
        addMessage({
          id: `tool-${String(event.data.callId)}`,
          seq: event.seq,
          time: event.time,
          kind: 'tool',
          title: event.data.name,
          status: 'running',
          detail: prettyJson(event.data.arguments),
        }, event.data.turn)
        break
      }
      case 'tool/result': {
        // Merge the result into its call card so one tool reads as one row;
        // a standalone card is kept only when the call is absent from this
        // history page (out-of-order tail).
        const callId = String(event.data.message.source.callId)
        const status = event.data.error === undefined ? 'success' : 'error'
        const result = blockText(event.data.message.content, labels)
        const callIndex = messages.findIndex((item) => item.id === `tool-${callId}`)
        const call = messages[callIndex]
        if (call !== undefined) {
          messages[callIndex] = { ...call, status, result }
        } else {
          addMessage({
            id: `tool-${callId}-result`,
            seq: event.seq,
            time: event.time,
            kind: 'tool',
            title: labels.toolResult,
            status,
            detail: result,
          }, event.data.turn)
        }
        break
      }
      case 'command/run': {
        const commandId = String(event.data.commandId)
        const done = commandDones.get(commandId)
        addMessage(commandItem(commandId, {
          seq: event.seq,
          time: event.time,
          name: event.data.name,
          ...(event.data.args === undefined ? {} : { args: event.data.args }),
        }, done, labels))
        break
      }
      case 'command/done': {
        const commandId = String(event.data.commandId)
        if (commandRuns.has(commandId)) break
        addMessage(commandItem(commandId, undefined, {
          seq: event.seq,
          time: event.time,
          kind: event.data.kind,
          ...(event.data.text === undefined ? {} : { text: event.data.text }),
        }, labels))
        break
      }
      case 'todo/write':
        todos = event.data.todos.map((item) => ({ content: item.content, status: item.status }))
        break
      case 'turn/end':
        if (event.data.reason.kind !== 'completed') {
          addMessage({
            id: `turn-${event.data.turn}-end`,
            seq: event.seq,
            time: event.time,
            kind: 'notice',
            title: turnEndTitle(event.data.reason.kind, labels),
            status: event.data.reason.kind === 'error' ? 'error' : 'info',
            ...('error' in event.data.reason ? { detail: event.data.reason.error.message } : {}),
          }, event.data.turn)
        }
        break
      default:
        break
    }
  }

  for (const [key, partial] of partials) {
    // A page-edge can slice between a step's packed chunk rows and its
    // finalized `assistant/message`, leaving old steps' partials behind
    // forever: several "Thinking…" bubbles pinned mid-transcript with
    // spinner-tool cards around them. A step is only truly streaming while
    // no later step of the same turn (and no later turn) has produced an
    // event — drop every stale partial older than the newest seen step.
    const turn = turnFromStepKey(key)
    const step = Number(key.slice(key.indexOf(':') + 1))
    const stale = turn < newestStep.turn
      || (turn === newestStep.turn && step < newestStep.step)
      || finalSteps.has(key)
    if (stale) continue
    addMessage({
      id: `partial-${key}`,
      seq: partial.seq,
      time: partial.time,
      kind: 'message',
      role: 'assistant',
      status: 'running',
      streamKey: key,
      blocks: partial.blocks(),
    }, turnFromStepKey(key))
  }
  messages.sort((left, right) => left.seq - right.seq)
  attachTurnDurations(messages, messageTurns, projectTurnDurations(entries))
  const turnActivity = projectTurnActivityScope(entries)
  return { messages, todos, ...(retry === undefined ? {} : { retry }), ...(turnActivity === undefined ? {} : { turnActivity }) }
}

/** Attaches one cumulative footer per turn to its last visible item. */
function attachTurnDurations(
  messages: ChatItem[],
  messageTurns: ReadonlyMap<string, number>,
  durations: ReadonlyMap<number, TurnDurationView>,
): void {
  // Attach to the turn's very last item (which may be a tool card) so the
  // cumulative timer sits below the tool calls instead of above them.
  // Falls back to the last assistant message when no last item is recorded.
  const lastAssistantIndex = new Map<number, number>()
  const lastIndex = new Map<number, number>()
  messages.forEach((message, index) => {
    const turn = messageTurns.get(message.id)
    if (turn === undefined) return
    lastIndex.set(turn, index)
    if (message.kind === 'message' && message.role === 'assistant') lastAssistantIndex.set(turn, index)
  })
  for (const [turn, duration] of durations) {
    const index = lastIndex.get(turn) ?? lastAssistantIndex.get(turn)
    const message = index === undefined ? undefined : messages[index]
    if (index !== undefined && message !== undefined && message.workDuration === undefined) {
      messages[index] = { ...message, workDuration: duration }
    }
  }
}

function commandItem(
  commandId: string,
  run: { readonly seq: number; readonly time: number; readonly name: string; readonly args?: string } | undefined,
  done: { readonly seq: number; readonly time: number; readonly kind: 'success' | 'error'; readonly text?: string } | undefined,
  labels: WorkbenchLabels,
): ChatItem {
  const title = run === undefined ? labels.slashCommand : `/${run.name}${run.args ?? ''}`
  return {
    id: `command-${commandId}`,
    seq: run?.seq ?? done?.seq ?? 0,
    time: run?.time ?? done?.time ?? 0,
    kind: 'notice',
    title,
    status: done === undefined ? 'running' : done.kind,
    ...(done?.text === undefined ? {} : { detail: done.text }),
  }
}

class PartialBlocks {
  readonly seq: number
  readonly time: number
  private readonly values = new Map<number, ChatBlock>()
  private readonly times = new Map<number, TurnDurationView>()
  private usage: { readonly reasoningTokens?: number } | undefined

  constructor(seq: number, time: number, private readonly labels: WorkbenchLabels) {
    this.seq = seq
    this.time = time
  }

  push(chunk: Extract<HistoryEntry['event'], { type: 'assistant/chunk' }>['data']['chunk'], time: number): void {
    switch (chunk.type) {
      case 'block-start':
        if (chunk.blockType === 'text' || chunk.blockType === 'reasoning') {
          this.values.set(chunk.index, { kind: chunk.blockType, text: '', streaming: true })
          this.times.set(chunk.index, { startedAt: time })
        }
        break
      case 'text-delta':
        this.append(chunk.index, 'text', chunk.text)
        this.markStarted(chunk.index, time)
        break
      case 'reasoning-delta':
        this.append(chunk.index, 'reasoning', chunk.text)
        this.markStarted(chunk.index, time)
        break
      case 'usage':
        this.usage = chunk.usage
        break
      case 'block-end': {
        const blocks = projectBlocks([chunk.block], this.labels)
        const block = blocks[0]
        if (block !== undefined) this.values.set(chunk.index, block)
        this.times.set(chunk.index, { startedAt: this.times.get(chunk.index)?.startedAt ?? time, endedAt: time })
        break
      }
      default:
        break
    }
  }

  blocks(): ChatBlock[] {
    const entries = [...this.values.entries()].sort(([a], [b]) => a - b)
    // The step's adapter-reported reasoning tokens cover the whole step, so
    // attach them to the final reasoning block where the count is complete.
    let lastReasoningIndex = -1
    for (const [index, value] of entries) {
      if (value.kind === 'reasoning') lastReasoningIndex = index
    }
    return entries.map(([index, value]) => {
      const time = value.kind === 'reasoning' ? this.times.get(index) : undefined
      const tokens = value.kind === 'reasoning' && index === lastReasoningIndex
        ? this.usage?.reasoningTokens
        : undefined
      if (time === undefined && tokens === undefined) return value
      return {
        ...value,
        ...(time === undefined ? {} : { duration: time }),
        ...(tokens === undefined ? {} : { reasoningTokens: tokens }),
      }
    })
  }

  private markStarted(index: number, time: number): void {
    if (!this.times.has(index)) this.times.set(index, { startedAt: time })
  }

  private append(index: number, kind: 'text' | 'reasoning', text: string): void {
    const previous = this.values.get(index)
    this.values.set(index, { kind, text: (previous?.kind === kind ? previous.text : '') + text, streaming: true })
  }
}

/** Like projectBlocks, attaching chunk timing and usage to reasoning blocks by content index. */
function projectTimedBlocks(
  content: readonly unknown[],
  times: ReadonlyMap<number, TurnDurationView> | undefined,
  usage: { readonly reasoningTokens?: number } | undefined,
  labels: WorkbenchLabels,
): ChatBlock[] {
  const result: ChatBlock[] = []
  content.forEach((value, index) => {
    const block = projectBlocks([value], labels)[0]
    if (block === undefined) return
    const time = block.kind === 'reasoning' ? times?.get(index) : undefined
    const tokens = block.kind === 'reasoning' ? usage?.reasoningTokens : undefined
    if (time === undefined && tokens === undefined) {
      result.push(block)
      return
    }
    result.push({
      ...block,
      ...(time === undefined ? {} : { duration: time }),
      ...(tokens === undefined ? {} : { reasoningTokens: tokens }),
    })
  })
  return result
}

function projectBlocks(blocks: readonly unknown[], labels: WorkbenchLabels): ChatBlock[] {
  const result: ChatBlock[] = []
  for (const value of blocks) {
    if (!isRecord(value) || typeof value.type !== 'string') continue
    if ((value.type === 'text' || value.type === 'reasoning') && typeof value.text === 'string') {
      result.push({ kind: value.type, text: value.text })
    } else if (value.type === 'file') {
      const ref = isRecord(value.ref) ? value.ref : value
      const name = typeof ref.name === 'string' ? ref.name : typeof ref.path === 'string' ? ref.path : 'File'
      result.push({ kind: 'text', text: `[${name}]` })
    } else if (value.type === 'image') {
      result.push({ kind: 'image', text: labels.imageAttachment })
    }
  }
  return result
}

function blockText(blocks: readonly unknown[], labels: WorkbenchLabels): string {
  const output: string[] = []
  const visit = (values: readonly unknown[]): void => {
    for (const value of values) {
      if (!isRecord(value)) continue
      if (typeof value.text === 'string') output.push(value.text)
      if (Array.isArray(value.content)) visit(value.content)
    }
  }
  visit(blocks)
  return output.join('\n').trim() || labels.completed
}

function fallbackTitle(summary: SessionSummary, labels: WorkbenchLabels): string {
  const folder = summary.cwd?.split(/[\\/]/u).filter(Boolean).at(-1)
  return folder === undefined ? `${labels.session} ${String(summary.sessionId).slice(0, 8)}` : folder
}

function contextTitle(source: { readonly kind: string }, labels: WorkbenchLabels): string {
  return source.kind === 'plugin' ? labels.context : source.kind
}

function stepKey(turn: number, step: number): string {
  return `${turn}:${step}`
}

function turnFromStepKey(key: string): number {
  return Number(key.slice(0, key.indexOf(':')))
}

function prettyJson(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value), undefined, 2)
  } catch {
    return value
  }
}

function turnEndTitle(kind: string, labels: WorkbenchLabels): string {
  if (kind === 'aborted') return labels.generationStopped
  if (kind === 'max-tokens') return labels.outputLimitReached
  if (kind === 'blocked') return labels.taskBlocked
  return labels.turnFailed
}

function isReplacement(value: unknown): boolean {
  return isRecord(value) && value.op === 'replace'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isGoalPhase(value: unknown): value is GoalView['phase'] {
  return value === 'active' || value === 'paused' || value === 'blocked' || value === 'complete'
}
