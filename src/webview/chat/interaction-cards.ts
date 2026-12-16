import type { ActiveSessionView, PendingApprovalView, PendingQuestionView } from '../../domain/workbench-state.js'
import type { MessageArguments, WebviewMessageKey } from '../localization.js'

export interface QuestionAnswerSubmission {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

export interface InteractionCardHandlers {
  readonly document: Document
  readonly language: string
  readonly translate: (key: WebviewMessageKey, args?: MessageArguments) => string
  readonly onAnswerApproval: (key: string, outcome: 'allowed-once' | 'rejected') => void
  readonly onAnswerQuestions: (key: string, answers: readonly QuestionAnswerSubmission[]) => void
}

/** Builds all active approval and question cards for the conversation dock. */
export function buildInteractionFragment(
  active: Pick<ActiveSessionView, 'approvals' | 'questions'> | undefined,
  handlers: InteractionCardHandlers,
): DocumentFragment {
  const fragment = handlers.document.createDocumentFragment()
  for (const approval of active?.approvals ?? []) {
    fragment.append(renderApprovalCard(approval, handlers))
  }
  for (const pending of active?.questions ?? []) {
    fragment.append(renderQuestionCard(pending, handlers))
  }
  return fragment
}

/** Resolves a localized string map from DSH `intent.display` against the VS Code UI language. */
export function resolveIntentLocaleText(
  map: Readonly<Record<string, string>> | undefined,
  language: string,
): string | undefined {
  if (map === undefined) return undefined
  const normalized = language.trim().toLowerCase()
  if (normalized !== '') {
    const exact = map[normalized]
    if (exact !== undefined) return exact
    const primary = normalized.split('-')[0]
    if (primary !== undefined) {
      const base = map[primary]
      if (base !== undefined) return base
    }
  }
  return map.en
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag)
  if (className !== '') element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function renderApprovalCard(approval: PendingApprovalView, handlers: InteractionCardHandlers): HTMLElement {
  const { document: doc, translate: t } = handlers
  const card = el(doc, 'section', 'interaction-card warning')
  card.append(el(doc, 'strong', '', t('approvalRequired', { tool: approval.toolName })))
  if (approval.reason) card.append(el(doc, 'p', '', approval.reason))
  const actions = el(doc, 'div', 'interaction-actions')
  const reject = el(doc, 'button', 'secondary-button', t('reject'))
  reject.type = 'button'
  reject.addEventListener('click', () => handlers.onAnswerApproval(approval.key, 'rejected'))
  const allow = el(doc, 'button', 'primary-button', t('allowOnce'))
  allow.type = 'button'
  allow.addEventListener('click', () => handlers.onAnswerApproval(approval.key, 'allowed-once'))
  actions.append(reject, allow)
  card.append(actions)
  return card
}

function renderQuestionCard(pending: PendingQuestionView, handlers: InteractionCardHandlers): HTMLElement {
  const single = pending.questions.length === 1 ? pending.questions[0] : undefined
  if (single?.intent?.kind === 'approval') {
    return renderApprovalIntentCard(pending.key, single, single.intent, handlers)
  }
  if (single !== undefined
    && single.id === 'cua-first-use'
    && !single.multiSelect
    && single.intent === undefined
    && single.options.length === 1) {
    return renderFirstUseNoticeCard(pending.key, single, single.options[0]!.label, handlers)
  }
  return renderGenericQuestionForm(pending, handlers)
}

function renderApprovalIntentCard(
  key: string,
  question: PendingQuestionView['questions'][number],
  intent: Extract<NonNullable<PendingQuestionView['questions'][number]['intent']>, { readonly kind: 'approval' }>,
  handlers: InteractionCardHandlers,
): HTMLElement {
  const { document: doc, language, translate: t } = handlers
  const card = el(doc, 'section', 'interaction-card warning approval-intent-card')
  if (intent.subject !== undefined) {
    const subjectRow = el(doc, 'div', 'approval-subject')
    if (intent.subject.icon !== undefined) {
      const icon = doc.createElement('img')
      icon.className = 'approval-subject-icon'
      icon.src = intent.subject.icon
      icon.alt = ''
      icon.width = 18
      icon.height = 18
      subjectRow.append(icon)
    }
    subjectRow.append(el(doc, 'strong', 'approval-subject-name', intent.subject.name))
    card.append(subjectRow)
  }
  const prompt = resolveIntentLocaleText(intent.display?.question, language) ?? question.question
  const detail = resolveIntentLocaleText(intent.display?.detail, language) ?? question.detail
  card.append(el(doc, 'strong', 'approval-question', prompt))
  if (detail !== undefined && detail.trim() !== '') {
    card.append(el(doc, 'p', 'approval-detail', detail))
  }
  const sessionApproveLabel = resolveIntentLocaleText(intent.display?.approve, language) ?? t('allowForSession')
  let rememberInput: HTMLInputElement | undefined
  if (intent.remember !== undefined) {
    const label = el(doc, 'label', 'approval-remember')
    rememberInput = doc.createElement('input')
    rememberInput.type = 'checkbox'
    label.append(rememberInput, el(doc, 'span', '', t('rememberChoice')))
    card.append(label)
  }
  const actions = el(doc, 'div', 'interaction-actions')
  const reject = el(doc, 'button', 'secondary-button', t('deny'))
  reject.type = 'button'
  const approve = el(doc, 'button', 'primary-button', sessionApproveLabel)
  approve.type = 'button'
  const syncButtonLabels = (): void => {
    const persistent = rememberInput?.checked === true && intent.remember !== undefined
    reject.textContent = persistent ? t('alwaysDeny') : t('deny')
    approve.textContent = persistent ? t('alwaysAllow') : sessionApproveLabel
  }
  rememberInput?.addEventListener('change', syncButtonLabels)
  reject.addEventListener('click', () => {
    const chosen = rememberInput?.checked === true && intent.remember !== undefined
      ? intent.remember.reject
      : intent.reject
    handlers.onAnswerQuestions(key, [{ id: question.id, selected: [chosen] }])
  })
  approve.addEventListener('click', () => {
    const chosen = rememberInput?.checked === true && intent.remember !== undefined
      ? intent.remember.approve
      : intent.approve
    handlers.onAnswerQuestions(key, [{ id: question.id, selected: [chosen] }])
  })
  actions.append(reject, approve)
  card.append(actions)
  return card
}

function renderFirstUseNoticeCard(
  key: string,
  question: PendingQuestionView['questions'][number],
  optionLabel: string,
  handlers: InteractionCardHandlers,
): HTMLElement {
  const { document: doc, translate: t } = handlers
  const card = el(doc, 'section', 'interaction-card notice-intent-card')
  card.append(el(doc, 'strong', '', question.question))
  if (question.detail !== undefined && question.detail.trim() !== '') {
    card.append(el(doc, 'p', 'approval-detail', question.detail))
  }
  const actions = el(doc, 'div', 'interaction-actions')
  const ack = el(doc, 'button', 'primary-button', t('gotIt'))
  ack.type = 'button'
  ack.addEventListener('click', () => {
    handlers.onAnswerQuestions(key, [{ id: question.id, selected: [optionLabel] }])
  })
  actions.append(ack)
  card.append(actions)
  return card
}

function renderGenericQuestionForm(pending: PendingQuestionView, handlers: InteractionCardHandlers): HTMLElement {
  const { document: doc, translate: t } = handlers
  const form = el(doc, 'form', 'interaction-card question-card')
  form.append(el(doc, 'strong', '', t('questionRequired')))
  for (const question of pending.questions) {
    const fieldset = doc.createElement('fieldset')
    const legend = el(doc, 'legend', '', question.header || question.question)
    fieldset.append(legend)
    if (question.header) fieldset.append(el(doc, 'p', 'question-text', question.question))
    if (question.detail) fieldset.append(el(doc, 'pre', 'question-detail', question.detail))
    for (const option of question.options) {
      const label = el(doc, 'label', 'question-option')
      const input = doc.createElement('input')
      input.type = question.multiSelect ? 'checkbox' : 'radio'
      input.name = `question-${question.id}`
      input.value = option.label
      label.append(input, el(doc, 'span', '', option.label))
      if (option.description) label.append(el(doc, 'small', '', option.description))
      fieldset.append(label)
    }
    const custom = doc.createElement('input')
    custom.className = 'custom-answer'
    custom.name = `custom-${question.id}`
    custom.placeholder = t('otherAnswer')
    fieldset.append(custom)
    form.append(fieldset)
  }
  const submit = el(doc, 'button', 'primary-button', t('submitAnswer'))
  submit.type = 'submit'
  form.append(submit)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const answers = pending.questions.map((question) => {
      const customValue = (form.querySelector(`[name="custom-${cssEscape(question.id)}"]`) as HTMLInputElement | null)?.value || undefined
      return {
        id: question.id,
        selected: Array.from(form.querySelectorAll<HTMLInputElement>(`[name="question-${cssEscape(question.id)}"]:checked`)).map((input) => input.value),
        ...(customValue === undefined ? {} : { custom: customValue }),
      }
    })
    handlers.onAnswerQuestions(pending.key, answers)
  })
  return form
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/gu, '\\$&')
}
