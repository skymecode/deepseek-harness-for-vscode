import { describe, expect, it } from 'vitest'

import { ComposerConfigurationStore, effortTone, modelsForSource } from '../src/webview/composer-configuration/store.js'
import type { ComposerConfigurationInput } from '../src/webview/composer-configuration/types.js'

describe('composer configuration store', () => {
  it('stages choices without changing the host-owned current configuration', () => {
    const store = new ComposerConfigurationStore()
    store.update(input({ blank: true }))

    const model = store.selectModel('deepseek-official', 'deepseek-v4-pro')
    const preset = store.selectPreset('code')
    const effort = store.selectReasoning(2)

    expect(model?.selection.model).toBe('deepseek-v4-pro')
    expect(preset?.selection.agentPreset).toBe('code')
    expect(effort?.selection).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
      agentPreset: 'code',
    })
    expect(effort?.dirty).toBe(true)
    expect(effort?.presetLocked).toBe(false)
  })

  it('clears a submitted draft when the host state catches up', () => {
    const store = new ComposerConfigurationStore()
    store.update(input({ blank: true }))
    store.selectPreset('minimal')
    store.markSubmitted()

    const applied = store.update(input({
      blank: true,
      current: {
        provider: 'deepseek-official',
        model: 'deepseek-v4-flash',
        reasoningEffort: 'high',
        agentPreset: 'minimal',
      },
    }))

    expect(applied?.selection.agentPreset).toBe('minimal')
    expect(applied?.dirty).toBe(false)
  })

  it('keeps submitted configuration scoped to its original session', () => {
    const store = new ComposerConfigurationStore()
    store.update(input())
    store.selectModel('deepseek-official', 'deepseek-v4-pro')
    store.selectPreset('code')
    store.markSubmitted()

    const freshSession = store.update(input({
      sessionId: 'session-2',
      blank: true,
      current: {
        provider: 'deepseek-official',
        model: 'deepseek-v4-flash',
        reasoningEffort: 'high',
        agentPreset: 'code',
      },
    }))

    expect(freshSession?.selection.model).toBe('deepseek-v4-flash')
    expect(freshSession?.selection.agentPreset).toBe('code')

    const unsubmitted = new ComposerConfigurationStore()
    unsubmitted.update(input())
    unsubmitted.selectModel('deepseek-official', 'deepseek-v4-pro')
    expect(unsubmitted.update(input({ sessionId: 'session-3' }))?.selection.model).toBe('deepseek-v4-flash')
  })

  it('locks only the preset of a started session while keeping model and effort editable', () => {
    const store = new ComposerConfigurationStore()
    store.update(input())
    expect(store.selectPreset('code')?.selection.agentPreset).toBe('standard')
    expect(store.selectModel('deepseek-official', 'deepseek-v4-pro')?.selection.model).toBe('deepseek-v4-pro')
    expect(store.selectReasoning(2)?.selection.reasoningEffort).toBe('max')
    expect(store.snapshot()?.presetLocked).toBe(true)
  })

  it('keeps preset selection unlocked when a non-blank session still allows choosing its preset', () => {
    const store = new ComposerConfigurationStore()
    store.update(input({ blank: false, presetSelectable: true }))
    const selected = store.selectPreset('chat')
    expect(selected?.presetLocked).toBe(false)
    expect(selected?.selection.agentPreset).toBe('chat')
  })

  it('maps effort stops to distinct visual tones', () => {
    expect(effortTone('off', 0, 4)).toBe('off')
    expect(effortTone('low', 1, 4)).toBe('low')
    expect(effortTone('high', 2, 4)).toBe('high')
    expect(effortTone('max', 3, 4)).toBe('max')
    expect(effortTone('auto', 4, 5)).toBe('auto')
  })

  it('tracks the auto reasoning intent separately from the tier selection', () => {
    const store = new ComposerConfigurationStore()
    store.update(input())

    const auto = store.selectAuto()
    expect(auto?.autoActive).toBe(true)
    expect(auto?.selection.reasoningIntent).toBe('auto')
    expect(auto?.effortTone).toBe('auto')
    expect(auto?.dirty).toBe(true)

    // Picking a concrete tier on the slider leaves the auto layer.
    const tier = store.selectReasoning(1)
    expect(tier?.autoActive).toBe(false)
    expect(tier?.selection.reasoningIntent).toBeUndefined()
    expect(tier?.selection.reasoningEffort).toBe('high')

    // Toggling auto mode switches it on and off
    const toggledOn = store.toggleAuto()
    expect(toggledOn?.autoActive).toBe(true)
    expect(toggledOn?.selection.reasoningIntent).toBe('auto')

    const toggledOff = store.toggleAuto()
    expect(toggledOff?.autoActive).toBe(false)
    expect(toggledOff?.selection.reasoningIntent).toBeUndefined()
  })

  it('switches source without duplicating the two model choices', () => {
    const store = new ComposerConfigurationStore()
    const configured = input({
      sources: [
        { id: 'deepseek-official', label: 'DeepSeek Official' },
        { id: 'packycode', label: 'PackyCode' },
      ],
      models: [
        ...models('deepseek-official'),
        ...models('packycode'),
      ],
    })
    store.update(configured)
    store.selectModel('deepseek-official', 'deepseek-v4-pro')

    const switched = store.selectSource('packycode')

    expect(switched?.selection).toMatchObject({ provider: 'packycode', model: 'deepseek-v4-pro' })
    expect(switched?.source.label).toBe('PackyCode')
    expect(modelsForSource(configured.models, switched!.selection.provider).map((model) => model.id)).toEqual([
      'deepseek-v4-flash',
      'deepseek-v4-pro',
    ])
  })
})

function input(overrides: Partial<ComposerConfigurationInput> = {}): ComposerConfigurationInput {
  return {
    sessionId: 'session-1',
    connected: true,
    editable: true,
    blank: false,
    current: {
      provider: 'deepseek-official',
      model: 'deepseek-v4-flash',
      reasoningEffort: 'high',
      agentPreset: 'standard',
    },
    sources: [{ id: 'deepseek-official', label: 'DeepSeek Official' }],
    models: models('deepseek-official'),
    presets: [
      { id: 'standard', label: 'Standard' },
      { id: 'chat', label: 'Chat' },
      { id: 'code', label: 'PTC' },
      { id: 'minimal', label: 'Minimal' },
      { id: 'cordis', label: 'Creator' },
    ],
    fallbackReasoning: reasoning(),
    ...overrides,
  }
}

function models(provider: string) {
  return [
    {
      provider,
      providerName: provider,
      id: 'deepseek-v4-flash',
      label: 'DeepSeek V4 Flash',
      reasoning: reasoning(),
    },
    {
      provider,
      providerName: provider,
      id: 'deepseek-v4-pro',
      label: 'DeepSeek V4 Pro',
      reasoning: reasoning(),
    },
  ]
}

function reasoning() {
  return [
    { id: 'off', label: 'Off' },
    { id: 'high', label: 'High' },
    { id: 'max', label: 'Maximum' },
  ]
}
