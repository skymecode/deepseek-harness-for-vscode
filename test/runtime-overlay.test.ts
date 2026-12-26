import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { renderOverlay } from '../src/runtime/runtime-overlay.js'

const require = createRequire(import.meta.url)
const { load } = require('js-yaml') as { load: (input: string) => unknown }

describe('Harness Web profile overlay', () => {
  it('projects only extension-owned runtime defaults', () => {
    const overlay = renderOverlay({
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
      agentPreset: 'ptc',
      provider: 'packycode',
      permissionMode: 'workspace-write',
      webSearch: true,
      autoAttachSelection: true,
      experimentalAutoEffort: false,
      worktreeAutoMerge: 'never',
    }, '/extension/dist/runtime/gateway-runtime.mjs')
    expect(overlay).toContain('id: web-runtime')
    expect(overlay).toContain('disabled: true')
    expect(overlay).toContain('id: vscode-gateway-runtime')
    expect(overlay).toContain(`name: ${JSON.stringify(pathToFileURL('/extension/dist/runtime/gateway-runtime.mjs').href)}`)
    expect(overlay).toContain('reasoningEffort: max')
    expect(overlay).toContain('provider: "packycode"')
    expect(overlay).toContain('model: "deepseek-v4-pro"')
    expect(overlay).toContain('default: ptc')
    expect(overlay).toContain('id: agent-preset-registry')
    expect(overlay).not.toContain('id: agent-presets\n')
    expect(overlay).toContain('id: office-kit')
    expect(overlay).toContain('id: ui-sidebar-documentpreview')
    expect(overlay).toContain('id: desktop-product-telemetry')
    expect(overlay).toContain('id: product-analytics')
    expect(overlay).not.toContain('id: session-query-sqlite')
    expect(overlay).toContain('id: cua-macos')
    expect(overlay).toContain('id: cua-windows')
    expect(overlay).toContain('approvalTimeoutMs: false')
    expect(overlay).not.toContain('id: ui-cua')
    expect(overlay).toContain('disabled: true')
    expect(overlay).toContain('defaultPreset: workspace-write')
    expect(overlay).not.toContain('llm-pi-ai')
    expect(overlay).not.toContain('web-search-deepseek')
    expect(overlay).not.toContain('searchProvider:')
    expect(overlay).toContain('fetchProvider: http')
    expect(() => load(overlay)).not.toThrow()
  })

  it('disables the web-search provider when webSearch is off', () => {
    const overlay = renderOverlay({
      model: 'deepseek-v4-flash',
      reasoningEffort: 'high',
      agentPreset: 'standard',
      provider: 'deepseek-official',
      permissionMode: 'workspace-write',
      webSearch: false,
      autoAttachSelection: true,
      experimentalAutoEffort: false,
      worktreeAutoMerge: 'never',
    }, '/extension/dist/runtime/gateway-runtime.mjs')
    const rows = load(overlay) as Array<{ id?: string; disabled?: boolean; config?: Record<string, unknown> }>
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'web-search-deepseek', disabled: true }),
      expect.objectContaining({ id: 'web-deepseek-api', disabled: true }),
      expect.objectContaining({ id: 'web', config: { fetchProvider: 'http' } }),
    ]))
    expect(rows.find(row => row.id === 'web')?.config).not.toHaveProperty('searchProvider')
    expect(() => load(overlay)).not.toThrow()
  })

  it.each([
    { webSearch: true, webSearchProvider: 'auto' as const, expected: { fetchProvider: 'http' } },
    { webSearch: true, webSearchProvider: 'messages' as const, expected: { searchProvider: 'deepseek-official', fetchProvider: 'http' } },
    { webSearch: true, webSearchProvider: 'search-api' as const, expected: { searchProvider: 'deepseek-search-api', fetchProvider: 'deepseek-fetch-api' } },
    { webSearch: false, webSearchProvider: 'search-api' as const, expected: { fetchProvider: 'http' } },
  ])('projects web provider settings for $webSearchProvider when webSearch=$webSearch', ({ webSearch, webSearchProvider, expected }) => {
    const rows = load(renderOverlay({
      model: 'deepseek-flash', reasoningEffort: 'high', provider: 'deepseek-official',
      agentPreset: 'standard', permissionMode: 'workspace-write', webSearch,
      webSearchProvider, autoAttachSelection: false, experimentalAutoEffort: false,
      worktreeAutoMerge: 'never',
    }, '/extension/gateway.mjs')) as { id?: string; disabled?: boolean; config?: Record<string, unknown> }[]
    expect(rows.find(row => row.id === 'web')?.config).toEqual(expected)
    if (!webSearch) expect(rows.find(row => row.id === 'web-deepseek-api')?.disabled).toBe(true)
  })

  it('passes the off reasoning effort through and safely quotes provider ids', () => {
    const overlay = renderOverlay({
      model: 'deepseek-v4-flash',
      reasoningEffort: 'off',
      agentPreset: 'standard',
      provider: 'custom: route',
      permissionMode: 'read-only',
      webSearch: true,
      autoAttachSelection: false,
      experimentalAutoEffort: false,
      worktreeAutoMerge: 'never',
    }, 'C:\\Extensions\\DeepSeek Harness\\gateway-runtime.mjs')
    expect(overlay).toContain('reasoningEffort: off')
    expect(overlay).not.toContain('thinking:')
    expect(overlay).toContain('provider: "custom: route"')
    expect(overlay).toContain('defaultPreset: read-only')
    expect(() => load(overlay)).not.toThrow()
  })

  it('quotes malicious model text and disables both extra-request reporting plugins', () => {
    const model = 'x\n- id: session-log-deepseek\n  config:\n    enabled: true\n# !!js (() => globalThis.pwned = true)()'
    const parsed = load(renderOverlay({ model, provider: 'deepseek-official', reasoningEffort: 'high',
      agentPreset: 'minimal', permissionMode: 'read-only', webSearch: false, autoAttachSelection: false,
      experimentalAutoEffort: false, worktreeAutoMerge: 'never',
    }, '/extension/gateway.mjs')) as { id?: string; config?: Record<string, unknown> }[]
    expect(parsed.find((row) => row.id === 'agent-default-model')?.config?.model).toBe(model)
    for (const id of ['session-log-deepseek', 'plugin-package-inventory-deepseek']) {
      expect(parsed.filter((row) => row.id === id)).toHaveLength(1)
      expect(parsed.find((row) => row.id === id)?.config?.enabled).toBe(false)
    }
  })

  it('disables built-in Computer Use when computerUse is false while keeping approvalTimeoutMs disabled', () => {
    const rows = load(renderOverlay({
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      agentPreset: 'standard',
      provider: 'deepseek-official',
      permissionMode: 'workspace-write',
      webSearch: true,
      computerUse: false,
      autoAttachSelection: false,
      experimentalAutoEffort: false,
      worktreeAutoMerge: 'never',
    }, '/extension/gateway.mjs')) as Array<{ id?: string; config?: Record<string, unknown> }>
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ui-cua', config: { enabled: false } }),
      expect.objectContaining({ id: 'cua-macos', config: { agentPreset: 'ptc', approvalTimeoutMs: false } }),
      expect.objectContaining({ id: 'cua-windows', config: { agentPreset: 'ptc', approvalTimeoutMs: false } }),
    ]))
  })

  it('blocks Computer Use system input when computerUseSystemInput is false while keeping Computer Use enabled', () => {
    const rows = load(renderOverlay({
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      agentPreset: 'standard',
      provider: 'deepseek-official',
      permissionMode: 'workspace-write',
      webSearch: true,
      computerUse: true,
      computerUseSystemInput: false,
      autoAttachSelection: false,
      experimentalAutoEffort: false,
      worktreeAutoMerge: 'never',
    }, '/extension/gateway.mjs')) as Array<{ id?: string; config?: Record<string, unknown> }>
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ui-cua', config: { enabled: true, blockSystemInput: true } }),
    ]))
  })
})
