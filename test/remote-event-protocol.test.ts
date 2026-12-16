import { describe, expect, it } from 'vitest'
import { parseRemoteEvent } from '../src/gateway/remote-event-protocol.js'
import { projectInteractionRequest } from '../src/gateway/interaction-request.js'
import { approvalFrame, questionFrame } from './helpers/interaction-frames.js'

describe('remote-event wire adapter', () => {
  it('decodes all four official frame types without inventing a sessionId', () => {
    expect(parseRemoteEvent({ type: 'ready', clientId: 'client-1', host: { home: '/tmp' } })).toEqual({ type: 'ready', clientId: 'client-1' })
    const emit = { type: 'emit', event: 'api-session/status', args: ['background', true] }
    expect(parseRemoteEvent(emit)).toEqual(emit)
    expect(parseRemoteEvent(approvalFrame())).toEqual(approvalFrame())
    expect(parseRemoteEvent({ type: 'cancel', eventId: 'request-1' })).toEqual({ type: 'cancel', eventId: 'request-1' })
  })

  it.each([
    null, [], {}, { type: 'unknown' }, { type: 'ready', clientId: '' },
    { type: 'emit', event: 'api-session/status', args: null },
    { type: 'cancel', eventId: 42 },
    { ...approvalFrame(), agentId: undefined }, { ...approvalFrame(), agentId: ' ' },
    { ...approvalFrame(), eventId: '' }, { ...approvalFrame(), request: null },
  ])('ignores malformed input %#', (value) => {
    expect(parseRemoteEvent(value)).toBeUndefined()
  })
})

describe('actionable interaction projection', () => {
  it('uses the official request names and preserves question descriptions and choices', () => {
    expect(projectInteractionRequest(approvalFrame(), 'key')).toEqual({ kind: 'approval', view: { key: 'key', toolName: 'bash', reason: 'Run tests' } })
    expect(projectInteractionRequest(questionFrame(), 'key')).toEqual({
      kind: 'question', view: { key: 'key', questions: [{
        id: 'scope', question: 'Which tests?', header: 'Tests', detail: 'Choose a scope',
        options: [{ label: 'Unit', description: 'Fast checks' }, { label: 'Integration' }], multiSelect: true,
      }] },
    })
  })

  it.each(['approval/asked', 'question/asked', 'approval/decided'])('does not turn audit event %s into a new prompt', (event) => {
    expect(projectInteractionRequest({ ...approvalFrame(), event }, 'key')).toBeUndefined()
  })

  it('supports free-text questions without options', () => {
    const frame = { ...questionFrame(), request: { questions: [{ id: 'name', question: 'Name?' }] } }
    expect(projectInteractionRequest(frame, 'key')).toMatchObject({ view: { questions: [{ id: 'name', options: [], multiSelect: false }] } })
  })

  it.each([
    { questions: [null] }, { questions: [] }, { questions: [{ id: '', question: 'Name?' }] },
    { questions: [{ id: 'a', question: 'Name?', options: [null] }] },
    { questions: [{ id: 'a', question: 'Name?', options: {} }] },
    { questions: [{ id: 'a', question: 'A?' }, { id: 'a', question: 'B?' }] },
  ])('fails closed on malformed questions %# without breaking the event stream', (request) => {
    expect(projectInteractionRequest({ ...questionFrame(), request }, 'key')).toBeUndefined()
  })

  it('projects structured approval intents, sanitizes subject icons, and ignores malformed intents', () => {
    const pngIcon = 'data:image/png;base64,iVBORw0KGgo='
    const frame = {
      ...questionFrame(),
      request: {
        questions: [{
          id: 'cua-app-access',
          question: 'Allow computer use to control Safari?',
          detail: 'Once allowed, the agent can view and operate this app.',
          options: [
            { label: 'Allow for this session' },
            { label: 'Deny' },
            { label: 'Always allow' },
            { label: 'Always deny' },
          ],
          intent: {
            kind: 'approval',
            approve: 'Allow for this session',
            reject: 'Deny',
            remember: { approve: 'Always allow', reject: 'Always deny' },
            subject: { name: 'Safari', icon: pngIcon },
            display: {
              question: { en: 'Allow agent?', zh: '允许智能体操作此应用吗？' },
              detail: { en: 'Detail', zh: '说明' },
              approve: { en: 'Allow for this session', zh: '本会话允许' },
            },
          },
        }],
      },
    }
    expect(projectInteractionRequest(frame, 'key')).toEqual({
      kind: 'question',
      view: {
        key: 'key',
        questions: [{
          id: 'cua-app-access',
          question: 'Allow computer use to control Safari?',
          detail: 'Once allowed, the agent can view and operate this app.',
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
            subject: { name: 'Safari', icon: pngIcon },
            display: {
              question: { en: 'Allow agent?', zh: '允许智能体操作此应用吗？' },
              detail: { en: 'Detail', zh: '说明' },
              approve: { en: 'Allow for this session', zh: '本会话允许' },
            },
          },
        }],
      },
    })

    const unsafeIconFrame = {
      ...questionFrame(),
      request: {
        questions: [{
          id: 'cua-app-access',
          question: 'Allow?',
          options: [{ label: 'Allow' }, { label: 'Deny' }],
          intent: {
            kind: 'approval',
            approve: 'Allow',
            reject: 'Deny',
            subject: { name: 'Safari', icon: 'data:image/svg+xml;base64,PHN2Zz4=' },
          },
        }],
      },
    }
    expect(projectInteractionRequest(unsafeIconFrame, 'key')).toMatchObject({
      kind: 'question',
      view: { questions: [{ intent: { subject: { name: 'Safari' } } }] },
    })
    const projected = projectInteractionRequest(unsafeIconFrame, 'key')
    expect(projected?.kind === 'question' && projected.view.questions[0]?.intent?.kind === 'approval'
      ? projected.view.questions[0].intent.subject?.icon : 'unexpected').toBeUndefined()

    const badIntentFrame = {
      ...questionFrame(),
      request: {
        questions: [{
          id: 'q1',
          question: 'Proceed?',
          options: [{ label: 'Yes' }],
          intent: { kind: 'approval', approve: '' },
        }],
      },
    }
    const fallback = projectInteractionRequest(badIntentFrame, 'key')
    expect(fallback?.kind).toBe('question')
    expect(fallback?.kind === 'question' ? fallback.view.questions[0]?.intent : 'bad').toBeUndefined()
  })
})
