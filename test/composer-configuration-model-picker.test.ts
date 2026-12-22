import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Window } from 'happy-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workbenchHtml } from '../src/ui/workbench/view-html.js'
import { createComposerConfigurationComponent } from '../src/webview/composer-configuration/component.js'
import type { ComposerConfigurationInput } from '../src/webview/composer-configuration/types.js'

vi.mock('vscode', () => ({
  env: { language: 'en' },
  l10n: { t: (text: string) => text },
  Uri: { joinPath: (_base: unknown, ...parts: string[]) => parts.join('/') },
}))

const reasoning = [
  { id: 'off', label: 'Off' },
  { id: 'low', label: 'Low' },
  { id: 'high', label: 'High' },
  { id: 'max', label: 'Maximum' },
]

function createInput(): ComposerConfigurationInput {
  return {
    sessionId: 'session-1',
    connected: true,
    editable: true,
    blank: false,
    current: {
      provider: 'requesty',
      model: 'deepinfra/deepseek-v4.1-flash-1214',
      reasoningEffort: 'high',
      agentPreset: 'standard',
    },
    sources: [{ id: 'requesty', label: 'Requesty' }],
    models: [
      {
        provider: 'requesty',
        providerName: 'Requesty',
        id: 'deepinfra/deepseek-v4.1-flash-1017',
        label: 'deepinfra/deepseek-v4.1-flash-1017',
        reasoning,
      },
      {
        provider: 'requesty',
        providerName: 'Requesty',
        id: 'deepinfra/deepseek-v4.1-flash-1214',
        label: 'deepinfra/deepseek-v4.1-flash-1214',
        reasoning,
      },
    ],
    presets: [{ id: 'standard', label: 'Standard' }],
    fallbackReasoning: reasoning,
  }
}

describe('composer configuration model picker readability', () => {
  let browser: Window
  let document: Document

  beforeEach(async () => {
    browser = new Window()
    document = browser.document as unknown as Document
    const html = workbenchHtml(
      { asWebviewUri: () => '', cspSource: '' } as unknown as Parameters<typeof workbenchHtml>[0],
      {} as Parameters<typeof workbenchHtml>[1],
    )
    const parsed = new browser.DOMParser().parseFromString(html, 'text/html')
    document.body.innerHTML = parsed.body.innerHTML
    const styles = document.createElement('style')
    styles.textContent = await readFile(resolve(import.meta.dirname, '../media/chat.css'), 'utf8')
    document.head.append(styles)
  })

  afterEach(() => {
    document.head.replaceChildren()
    document.body.replaceChildren()
  })

  it('gives every model row a tooltip with the exact model id', () => {
    const component = createComposerConfigurationComponent({
      document,
      translate: (key) => String(key),
      onChange: vi.fn(),
    })
    component.update(createInput())

    const options = Array.from(document.querySelectorAll<HTMLButtonElement>('.configuration-model-list .configuration-option'))
    expect(options.map((option) => option.title)).toEqual([
      'deepinfra/deepseek-v4.1-flash-1017',
      'deepinfra/deepseek-v4.1-flash-1214',
    ])
  })

  it('keeps full model ids visible instead of ellipsizing them', async () => {
    const css = await readFile(resolve(import.meta.dirname, '../media/chat.css'), 'utf8')
    // The model group's label wraps rather than clipping the distinguishing suffix.
    const modelLabel = css.slice(css.indexOf('.configuration-model-group .configuration-option-copy strong {'))
    expect(modelLabel.slice(0, modelLabel.indexOf('}'))).toContain('white-space: normal')
    // The panel is wide enough for provider-qualified ids.
    expect(css).toContain('width: min(560px, calc(100% - 12px))')
    // The provider rail leaves the room to the model column.
    expect(css).toContain('grid-template-columns: minmax(88px, 28%) minmax(0, 1fr)')
  })
})
