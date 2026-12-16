import type { ActiveSessionView } from '../../domain/workbench-state.js'
import { elements, post, setInteractionSignature, interactionSignature, t } from './context.js'
import { buildInteractionFragment } from './interaction-cards.js'

export function renderInteractions(active: ActiveSessionView | undefined): void {
  const nextSignature = JSON.stringify({
    sessionId: active?.id,
    approvals: active?.approvals || [],
    questions: active?.questions || [],
  })
  if (nextSignature === interactionSignature) return
  setInteractionSignature(nextSignature)
  const language = globalThis.__DEEPSEEK_HARNESS_LOCALIZATION__?.language ?? 'en'
  const fragment = buildInteractionFragment(active, {
    document,
    language,
    translate: t,
    onAnswerApproval: (key, outcome) => post('answerApproval', { key, outcome }),
    onAnswerQuestions: (key, answers) => post('answerQuestions', { key, answers }),
  })
  elements.interactions.replaceChildren(fragment)
}
