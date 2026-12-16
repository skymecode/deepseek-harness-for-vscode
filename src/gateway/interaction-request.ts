import type { PendingApprovalView, PendingQuestionView, QuestionIntentView, QuestionOptionView } from '../domain/workbench-state.js'
import { isNonEmptyString, isRecord, type RemoteWaterfallEvent } from './remote-event-protocol.js'

const SAFE_ICON_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/u

export type InteractionView =
  | { readonly kind: 'approval'; readonly view: PendingApprovalView }
  | { readonly kind: 'question'; readonly view: PendingQuestionView }

/** Translate actionable requests, not the similarly named durable audit events. */
export function projectInteractionRequest(frame: RemoteWaterfallEvent, key: string): InteractionView | undefined {
  const request = frame.request
  if (frame.event === 'approval/request') {
    if (!isNonEmptyString(request.toolName)) return undefined
    return {
      kind: 'approval',
      view: { key, toolName: request.toolName, ...(typeof request.reason === 'string' ? { reason: request.reason } : {}) },
    }
  }
  if (frame.event !== 'user-questions/request' || !Array.isArray(request.questions) || request.questions.length === 0) return undefined
  const questions: PendingQuestionView['questions'][number][] = []
  const ids = new Set<string>()
  for (const item of request.questions) {
    if (!isRecord(item) || !isNonEmptyString(item.id) || !isNonEmptyString(item.question) || ids.has(item.id)) return undefined
    const options = projectOptions(item.options)
    if (options === undefined) return undefined
    const intent = projectIntent(item.intent)
    ids.add(item.id)
    questions.push({
      id: item.id,
      question: item.question,
      ...(typeof item.header === 'string' ? { header: item.header } : {}),
      ...(typeof item.detail === 'string' ? { detail: item.detail } : {}),
      options,
      multiSelect: item.multiSelect === true,
      ...(intent === undefined ? {} : { intent }),
    })
  }
  return { kind: 'question', view: { key, questions } }
}

function projectOptions(value: unknown): readonly QuestionOptionView[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const options: QuestionOptionView[] = []
  for (const item of value) {
    if (!isRecord(item) || !isNonEmptyString(item.label)) return undefined
    options.push({ label: item.label, ...(typeof item.description === 'string' ? { description: item.description } : {}) })
  }
  return options
}

function projectIntent(value: unknown): QuestionIntentView | undefined {
  if (!isRecord(value)) return undefined
  if (value.kind === 'plan-review') {
    return isNonEmptyString(value.approve) ? { kind: 'plan-review', approve: value.approve } : undefined
  }
  if (value.kind !== 'approval' || !isNonEmptyString(value.approve) || !isNonEmptyString(value.reject)) return undefined
  const remember = isRecord(value.remember) && isNonEmptyString(value.remember.approve) && isNonEmptyString(value.remember.reject)
    ? { approve: value.remember.approve, reject: value.remember.reject }
    : undefined
  const subject = isRecord(value.subject) && isNonEmptyString(value.subject.name)
    ? {
        name: value.subject.name,
        ...(typeof value.subject.icon === 'string' && SAFE_ICON_DATA_URL.test(value.subject.icon) ? { icon: value.subject.icon } : {}),
      }
    : undefined
  const display = projectIntentDisplay(value.display)
  return {
    kind: 'approval',
    approve: value.approve,
    reject: value.reject,
    ...(remember === undefined ? {} : { remember }),
    ...(subject === undefined ? {} : { subject }),
    ...(display === undefined ? {} : { display }),
  }
}

function projectIntentDisplay(value: unknown): {
  readonly question: Readonly<Record<string, string>>
  readonly detail?: Readonly<Record<string, string>>
  readonly approve?: Readonly<Record<string, string>>
} | undefined {
  if (!isRecord(value)) return undefined
  const question = stringMap(value.question)
  if (question === undefined) return undefined
  const detail = stringMap(value.detail)
  const approve = stringMap(value.approve)
  return {
    question,
    ...(detail === undefined ? {} : { detail }),
    ...(approve === undefined ? {} : { approve }),
  }
}

function stringMap(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined
  const entries: [string, string][] = []
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && item.trim() !== '') entries.push([key, item])
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}
