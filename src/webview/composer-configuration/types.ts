import type { PromptConfiguration } from '../../domain/prompt-configuration.js'

export interface ConfigurationOption {
  readonly id: string
  readonly label: string
  readonly description?: string
}

export interface ModelConfigurationOption extends ConfigurationOption {
  readonly provider: string
  readonly providerName: string
  readonly reasoning: readonly ConfigurationOption[]
  /** Whether the model accepts image input; drives the picker badge. */
  readonly imageInput?: boolean
  /** The model's effective context window (tokens); drives the composer context meter. */
  readonly contextWindow?: number
}

export interface ComposerConfigurationInput {
  readonly sessionId: string
  readonly connected: boolean
  readonly editable: boolean
  readonly blank: boolean
  /** Whether the session's preset can still be changed (defaults to `blank`). */
  readonly presetSelectable?: boolean
  readonly current: PromptConfiguration
  readonly sources: readonly ConfigurationOption[]
  readonly models: readonly ModelConfigurationOption[]
  readonly presets: readonly ConfigurationOption[]
  readonly fallbackReasoning: readonly ConfigurationOption[]
  readonly experimentalAutoEffort?: boolean
}

export type EffortTone = 'off' | 'low' | 'high' | 'max' | 'auto'

export interface ComposerConfigurationSnapshot {
  readonly input: ComposerConfigurationInput
  readonly selection: PromptConfiguration
  readonly source: ConfigurationOption
  readonly model: ModelConfigurationOption
  readonly preset: ConfigurationOption
  readonly reasoning: readonly ConfigurationOption[]
  readonly effort: ConfigurationOption
  readonly effortIndex: number
  /** Whether the session uses the extension-side auto reasoning layer. */
  readonly autoActive: boolean
  readonly effortTone: EffortTone
  readonly dirty: boolean
  readonly presetLocked: boolean
  readonly experimentalAutoEffort: boolean
}

export type ConfigurationSection = 'model' | 'preset' | 'reasoning'
