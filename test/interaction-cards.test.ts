// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { buildInteractionFragment, resolveIntentLocaleText } from '../src/webview/chat/interaction-cards.js'
import { createWebviewTranslator, localizeWebviewMessages } from '../src/webview/localization.js'

const chineseBundle = JSON.parse(readFileSync(`${process.cwd()}/l10n/bundle.l10n.zh-cn.json`, 'utf8')) as Record<string, string>

describe('interaction card rendering', () => {
  it('resolves localized intent copy from exact tag, primary subtag, then English fallback', () => {
    const map = { en: 'English', zh: '中文', 'zh-tw': '繁體' }
    expect(resolveIntentLocaleText(map, 'zh-TW')).toBe('繁體')
    expect(resolveIntentLocaleText(map, 'zh-CN')).toBe('中文')
    expect(resolveIntentLocaleText(map, 'fr')).toBe('English')
  })

  it('renders approval-intent CUA prompts without free-text input and toggles remember wire labels', () => {
    const onAnswerApproval = vi.fn()
    const onAnswerQuestions = vi.fn()
    const translate = createWebviewTranslator({
      language: 'zh-cn',
      messages: localizeWebviewMessages((message) => chineseBundle[message] ?? message),
    })
    const fragment = buildInteractionFragment({
      approvals: [],
      questions: [{
        key: 'q-cua',
        questions: [{
          id: 'cua-app-access',
          question: 'Allow computer use to control Safari?',
          detail: 'English detail',
          options: [
            { label: 'Allow for this session' },
            { label: 'Deny' },
            { label: 'Always allow' },
            { label: 'Always deny' },
          ],
          multiSelect: false,
          intent: {
            kind: 'approval',
            approve: 'Allow for this session',
            reject: 'Deny',
            remember: { approve: 'Always allow', reject: 'Always deny' },
            subject: { name: 'Safari', icon: 'data:image/png;base64,iVBORw0KGgo=' },
            display: {
              question: { en: 'Allow agent?', zh: '允许智能体自动操作此应用吗？' },
              detail: { en: 'English detail', zh: '允许后，智能体将能够查看并操作此应用。' },
              approve: { en: 'Allow for this session', zh: '本会话允许' },
            },
          },
        }],
      }],
    }, { document, language: 'zh-cn', translate, onAnswerApproval, onAnswerQuestions })

    const host = document.createElement('div')
    host.append(fragment)
    expect(host.querySelector('.custom-answer')).toBeNull()
    expect(host.querySelector('.approval-subject-name')?.textContent).toBe('Safari')
    expect(host.querySelector<HTMLImageElement>('.approval-subject-icon')?.src).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(host.querySelector('.approval-question')?.textContent).toBe('允许智能体自动操作此应用吗？')
    expect(host.querySelector('.approval-detail')?.textContent).toBe('允许后，智能体将能够查看并操作此应用。')

    const buttons = Array.from(host.querySelectorAll('button'))
    expect(buttons.map((b) => b.textContent)).toEqual(['拒绝', '本会话允许'])
    buttons[1]!.click()
    expect(onAnswerQuestions).toHaveBeenLastCalledWith('q-cua', [{ id: 'cua-app-access', selected: ['Allow for this session'] }])

    const remember = host.querySelector<HTMLInputElement>('.approval-remember input')!
    remember.checked = true
    remember.dispatchEvent(new Event('change'))
    expect(buttons.map((b) => b.textContent)).toEqual(['始终拒绝', '始终允许'])
    buttons[1]!.click()
    expect(onAnswerQuestions).toHaveBeenLastCalledWith('q-cua', [{ id: 'cua-app-access', selected: ['Always allow'] }])
    buttons[0]!.click()
    expect(onAnswerQuestions).toHaveBeenLastCalledWith('q-cua', [{ id: 'cua-app-access', selected: ['Always deny'] }])
  })

  it('renders the Computer Use first-use notice as a single-click acknowledgement', () => {
    const onAnswerQuestions = vi.fn()
    const translate = createWebviewTranslator({ language: 'en', messages: localizeWebviewMessages((m) => m) })
    const fragment = buildInteractionFragment({
      approvals: [],
      questions: [{
        key: 'q-first-use',
        questions: [{
          id: 'cua-first-use',
          question: 'New feature: computer use',
          detail: 'DeepSeek Harness can now operate desktop apps for you.',
          options: [{ label: 'Got it' }],
          multiSelect: false,
        }],
      }],
    }, { document, language: 'en', translate, onAnswerApproval: vi.fn(), onAnswerQuestions })

    const host = document.createElement('div')
    host.append(fragment)
    expect(host.querySelector('.custom-answer')).toBeNull()
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('Got it')
    button.click()
    expect(onAnswerQuestions).toHaveBeenCalledWith('q-first-use', [{ id: 'cua-first-use', selected: ['Got it'] }])
  })
})
