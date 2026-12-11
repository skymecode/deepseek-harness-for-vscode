import type { PromptConfiguration } from '../../domain/prompt-configuration.js'
import type {
  ComposerConfigurationInput,
  ComposerConfigurationSnapshot,
  EffortTone,
  ModelConfigurationOption,
} from './types.js'

interface ConfigurationDraft {
  readonly sessionId: string
  readonly selection: PromptConfiguration
  readonly submitted: boolean
}

/** Owns composer configuration state independently from DOM rendering. */
export class ComposerConfigurationStore {
  private input: ComposerConfigurationInput | undefined
  private draft: ConfigurationDraft | undefined

  update(input: ComposerConfigurationInput): ComposerConfigurationSnapshot | undefined {
    if (this.draft !== undefined && this.draft.sessionId !== input.sessionId) {
      this.draft = undefined
    }
    this.input = input
    const current = normalizeSelection(input.current, input)
    if (current === undefined) return undefined
    if (this.draft !== undefined) {
      const draft = normalizeSelection(this.draft.selection, input)
      if (draft === undefined || configurationEquals(draft, current)) this.draft = undefined
      else this.draft = { ...this.draft, selection: draft }
    }
    return this.snapshot()
  }

  snapshot(): ComposerConfigurationSnapshot | undefined {
    const input = this.input
    if (input === undefined) return undefined
    const current = normalizeSelection(input.current, input)
    const selection = normalizeSelection(this.draft?.selection ?? input.current, input)
    if (current === undefined || selection === undefined) return undefined
    const source = input.sources.find((option) => option.id === selection.provider)
    const model = findModel(input.models, selection.provider, selection.model)
    const preset = input.presets.find((option) => option.id === selection.agentPreset)
    if (source === undefined || model === undefined || preset === undefined) return undefined
    const reasoning = reasoningFor(model, input)
    const effortIndex = Math.max(0, reasoning.findIndex((option) => option.id === selection.reasoningEffort))
    const effort = reasoning[effortIndex]
    if (effort === undefined) return undefined
    return {
      input,
      selection,
      source,
      model,
      preset,
      reasoning,
      effort,
      effortIndex,
      autoActive: selection.reasoningIntent === 'auto',
      effortTone: selection.reasoningIntent === 'auto' ? 'auto' : effortTone(effort.id, effortIndex, reasoning.length),
      dirty: !configurationEquals(selection, current),
      presetLocked: !isPresetSelectable(input),
      experimentalAutoEffort: input.experimentalAutoEffort === true,
    }
  }

  selectModel(provider: string, modelId: string): ComposerConfigurationSnapshot | undefined {
    const snapshot = this.snapshot()
    const input = this.input
    if (snapshot === undefined || input === undefined) return undefined
    const model = findModel(input.models, provider, modelId)
    if (model === undefined) return snapshot
    const reasoning = reasoningFor(model, input)
    const requested = reasoning.some((option) => option.id === snapshot.selection.reasoningEffort)
      ? snapshot.selection.reasoningEffort
      : reasoning.some((option) => option.id === input.current.reasoningEffort)
        ? input.current.reasoningEffort
        : reasoning[0]?.id
    if (requested === undefined) return snapshot
    return this.stage({ ...snapshot.selection, provider, model: modelId, reasoningEffort: requested })
  }

  selectSource(provider: string): ComposerConfigurationSnapshot | undefined {
    const snapshot = this.snapshot()
    const input = this.input
    if (snapshot === undefined || input === undefined || !input.sources.some((source) => source.id === provider)) {
      return snapshot
    }
    const model = findModel(input.models, provider, snapshot.selection.model)
      ?? modelsForSource(input.models, provider)[0]
    return model === undefined ? snapshot : this.selectModel(provider, model.id)
  }

  selectPreset(agentPreset: string): ComposerConfigurationSnapshot | undefined {
    const snapshot = this.snapshot()
    if (snapshot === undefined || !isPresetSelectable(snapshot.input) || !snapshot.input.presets.some((option) => option.id === agentPreset)) return snapshot
    return this.stage({ ...snapshot.selection, agentPreset })
  }

  selectReasoning(index: number): ComposerConfigurationSnapshot | undefined {
    const snapshot = this.snapshot()
    if (snapshot === undefined) return undefined
    const bounded = Math.max(0, Math.min(snapshot.reasoning.length - 1, Math.round(index)))
    const effort = snapshot.reasoning[bounded]
    if (effort === undefined) return snapshot
    // Picking a concrete tier on the slider explicitly leaves the auto layer.
    return this.stage({
      provider: snapshot.selection.provider,
      model: snapshot.selection.model,
      reasoningEffort: effort.id,
      agentPreset: snapshot.selection.agentPreset,
    })
  }

  /** Switches the session's reasoning to the extension-side auto layer. */
  selectAuto(): ComposerConfigurationSnapshot | undefined {
    const snapshot = this.snapshot()
    if (snapshot === undefined) return undefined
    return this.stage({ ...snapshot.selection, reasoningIntent: 'auto' })
  }

  /** Toggles between auto reasoning mode and concrete reasoning tier. */
  toggleAuto(forceActive?: boolean): ComposerConfigurationSnapshot | undefined {
    const snapshot = this.snapshot()
    if (snapshot === undefined) return undefined
    const nextAuto = forceActive !== undefined ? forceActive : !snapshot.autoActive
    if (nextAuto) {
      return this.stage({ ...snapshot.selection, reasoningIntent: 'auto' })
    }
    return this.stage({
      provider: snapshot.selection.provider,
      model: snapshot.selection.model,
      reasoningEffort: snapshot.selection.reasoningEffort,
      agentPreset: snapshot.selection.agentPreset,
    })
  }

  markSubmitted(): void {
    if (this.draft !== undefined) this.draft = { ...this.draft, submitted: true }
  }

  reset(): void {
    this.draft = undefined
  }

  private stage(selection: PromptConfiguration): ComposerConfigurationSnapshot | undefined {
    const input = this.input
    if (input === undefined) return undefined
    this.draft = { sessionId: input.sessionId, selection, submitted: false }
    return this.snapshot()
  }
}

export function configurationEquals(left: PromptConfiguration, right: PromptConfiguration): boolean {
  return left.provider === right.provider
    && left.model === right.model
    && left.reasoningEffort === right.reasoningEffort
    && left.agentPreset === right.agentPreset
    && (left.reasoningIntent === 'auto') === (right.reasoningIntent === 'auto')
}

export function effortTone(id: string, index: number, count: number): EffortTone {
  // 'auto' sits after the maximum tick and resolves to a real tier only at
  // send time; give it its own tone so it never shares a colour with a tier.
  if (id.toLowerCase() === 'auto') return 'auto'
  if (id.toLowerCase() === 'off' || index === 0) return 'off'
  if (id.toLowerCase() === 'max' || id.toLowerCase() === 'maximum' || index === count - 1) return 'max'
  if (id.toLowerCase() === 'low') return 'low'
  return 'high'
}

function normalizeSelection(
  requested: PromptConfiguration,
  input: ComposerConfigurationInput,
): PromptConfiguration | undefined {
  const model = findModel(input.models, requested.provider, requested.model)
    ?? findModel(input.models, requested.provider, input.current.model)
    ?? modelsForSource(input.models, requested.provider)[0]
    ?? findModel(input.models, input.current.provider, input.current.model)
    ?? input.models[0]
  const preset = input.presets.find((option) => option.id === (isPresetSelectable(input) ? requested.agentPreset : input.current.agentPreset))
    ?? input.presets.find((option) => option.id === input.current.agentPreset)
    ?? input.presets[0]
  if (model === undefined || preset === undefined) return undefined
  const reasoning = reasoningFor(model, input)
  const effort = reasoning.find((option) => option.id === requested.reasoningEffort)
    ?? reasoning.find((option) => option.id === input.current.reasoningEffort)
    ?? reasoning[0]
  if (effort === undefined) return undefined
  return {
    provider: model.provider,
    // Send the model id exactly as the catalog advertises it. Relay providers
    // expose prefixed ids (`deepseek/deepseek-v4-flash` under the `commandcode`
    // group) and the runtime matches selectModel by that exact id; stripping
    // the prefix would produce "provider has no configured model".
    model: model.id,
    reasoningEffort: effort.id,
    agentPreset: preset.id,
    ...(requested.reasoningIntent === 'auto' ? { reasoningIntent: 'auto' as const } : {}),
  }
}

function isPresetSelectable(input: ComposerConfigurationInput): boolean {
  return input.presetSelectable ?? input.blank
}

function findModel(
  models: readonly ModelConfigurationOption[],
  provider: string,
  model: string,
): ModelConfigurationOption | undefined {
  // Relay catalogs expose prefixed ids (e.g. `deepseek/deepseek-v4-pro`) while
  // the session's current model may report the bare id (or vice versa). Match
  // on both the exact id and the suffix after the last `/`, but stay inside
  // the requested provider: crossing groups can attribute a model to a
  // provider that does not actually offer it (e.g. a `deepseek-v4-flash` pick
  // landing on the `commandcode` group), which the runtime rejects.
  const bare = model.split('/').pop() ?? model
  return models.find((option) =>
    option.provider === provider
    && (option.id === model || option.id.split('/').pop() === bare || option.id === bare))
}

export function modelsForSource(
  models: readonly ModelConfigurationOption[],
  provider: string,
): readonly ModelConfigurationOption[] {
  return models.filter((option) => option.provider === provider)
}

function reasoningFor(
  model: ModelConfigurationOption,
  input: ComposerConfigurationInput,
) {
  return model.reasoning.length > 0 ? model.reasoning : input.fallbackReasoning
}
