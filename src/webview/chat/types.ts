import type { HarnessConfiguration } from '../../config/configuration.js'
import type { ConnectionSettingsState } from '../../domain/connection-settings.js'
import type {
  CommandEntry,
  HarnessWorkbenchState,
} from '../../domain/workbench-state.js'
import type { ComposerConfigurationComponent } from '../composer-configuration/component.js'
import type { ComposerFeedback } from '../composer-feedback/component.js'
import type { DetailsPanel } from '../details-panel/component.js'
import type { ConnectionSettingsComponent } from '../connection-settings/component.js'
import type { ContextMeterComponent } from '../context-meter/component.js'
import type { EditorContextComponent } from '../editor-context/component.js'
import type { FileMentionComponent } from '../file-mention/component.js'
import type { PluginCenterComponent } from '../plugin-center/component.js'
import type { StreamingMessageComponent } from '../streaming-message/component.js'
import type { WorkDurationComponent } from '../work-duration/component.js'

/** Minimal VS Code webview API surface used by the chat UI. */
export interface VSCodeApi {
  postMessage(message: unknown): void
}

export interface FallbackOption {
  readonly id: string
  readonly label: string
  readonly description?: string
}

/** The `state` message the Extension Host publishes into the webview. */
export interface WebviewStatePayload {
  readonly type: 'state'
  readonly state: HarnessWorkbenchState
  readonly configuration: HarnessConfiguration
  readonly connectionSettings: ConnectionSettingsState
  /** Whether this window has a workspace folder open; history is scoped per project. */
  readonly workspaceFolderOpen: boolean
  readonly fallbackOptions: {
    readonly sources: readonly FallbackOption[]
    readonly models: readonly FallbackOption[]
    readonly reasoning: readonly FallbackOption[]
    readonly presets: readonly FallbackOption[]
  }
}

export interface ChatElements {
  readonly sessionAccess: HTMLElement
  readonly sessionAccessStatus: HTMLElement
  readonly sessionAccessLocation: HTMLElement
  readonly sessionAccessHint: HTMLElement
  readonly sessionResume: HTMLButtonElement
  readonly sessionRefresh: HTMLButtonElement
  readonly sessionOpenProject: HTMLButtonElement
  readonly manageMcp: HTMLButtonElement
  readonly connection: HTMLElement
  readonly historyToggle: HTMLElement
  readonly historyPanel: HTMLElement
  readonly historyClose: HTMLElement
  readonly historySource: HTMLElement
  readonly historySourceLabel: HTMLElement
  readonly historySourceDetails: HTMLButtonElement
  readonly historySearch: HTMLInputElement
  readonly sessionList: HTMLElement
  readonly newSession: HTMLButtonElement
  readonly sessionTitle: HTMLButtonElement
  readonly backParent: HTMLElement
  readonly fork: HTMLButtonElement
  readonly importSession: HTMLElement
  readonly historyImport: HTMLElement
  readonly historyArchived: HTMLButtonElement
  readonly historyScope: HTMLButtonElement
  readonly exportSession: HTMLElement
  readonly sessionStats: HTMLElement
  readonly sessionUsage: HTMLElement
  readonly headerMenu: HTMLElement
  readonly headerMenuToggle: HTMLButtonElement
  readonly headerStats: HTMLElement
  readonly permission: HTMLElement
  readonly permissionToggle: HTMLButtonElement
  readonly permissionToggleLabel: HTMLElement
  readonly permissionPopup: HTMLElement
  readonly permissionOptions: HTMLElement
  readonly permissionConfirm: HTMLElement
  readonly permissionConfirmAccept: HTMLButtonElement
  readonly permissionConfirmCancel: HTMLButtonElement
  readonly keyBanner: HTMLElement
  readonly setApiKey: HTMLElement
  readonly openConnectionSettings: HTMLButtonElement
  readonly worktreeBanner: HTMLElement
  readonly worktreeBannerText: HTMLElement
  readonly worktreeOpenSettings: HTMLButtonElement
  readonly openSettings: HTMLElement
  readonly loading: HTMLElement
  readonly error: HTMLElement
  readonly errorMessage: HTMLElement
  readonly retry: HTMLElement
  readonly showLogs: HTMLElement
  readonly chat: HTMLElement
  readonly transcript: HTMLElement
  readonly transcriptContent: HTMLElement
  readonly composerDock: HTMLElement
  readonly conversation: HTMLElement
  readonly loadOlder: HTMLElement
  readonly empty: HTMLElement
  readonly messages: HTMLElement
  readonly details: HTMLElement
  readonly detailsClose: HTMLButtonElement
  readonly composerAdd: HTMLButtonElement
  readonly composerAddMenu: HTMLElement
  readonly detailContent: HTMLElement
  readonly todoCount: HTMLElement
  readonly skillCount: HTMLElement
  readonly jobCount: HTMLElement
  readonly agentCount: HTMLElement
  readonly interactions: HTMLElement
  readonly prompt: HTMLTextAreaElement
  readonly imagePreviewList: HTMLElement
  readonly timelineToggle: HTMLElement
  readonly timelinePanel: HTMLElement
  readonly imageLightbox: HTMLElement
  readonly imageLightboxImage: HTMLImageElement
  readonly imageLightboxName: HTMLElement
  readonly imageLightboxClose: HTMLElement
  readonly commandMenu: HTMLElement
  readonly attachSelection: HTMLElement
  readonly send: HTMLButtonElement
  readonly composerStatus: HTMLElement
  readonly composerFeedback: HTMLElement
  readonly queuedPanel: HTMLElement
}

/** Component instances shared across the chat modules. */
export interface ChatComponents {
  detailsPanel: DetailsPanel
  composerFeedback: ComposerFeedback
  composerConfiguration: ComposerConfigurationComponent
  connectionSettings: ConnectionSettingsComponent
  contextMeter: ContextMeterComponent
  editorContext: EditorContextComponent
  fileMention: FileMentionComponent
  workDuration: WorkDurationComponent
  streamingMessage: StreamingMessageComponent
  pluginCenter: PluginCenterComponent
}

export interface PastedImage {
  readonly id: string
  readonly mediaType: string
  readonly data: string
  readonly name?: string
  readonly previewUrl: string
}

export type { OptimisticBubble } from '../../domain/optimistic-prompts.js'

export interface SearchResult {
  readonly sessionId: string
  readonly snippet: string
  readonly highlights?: readonly (readonly [number, number])[]
}

export interface CommandMenuState {
  readonly query: string
  index: number
  items: readonly CommandEntry[]
}
