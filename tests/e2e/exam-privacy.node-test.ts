import assert from 'node:assert/strict'
import test from 'node:test'
import { hasResidualSpeechTextInHtml } from './exam-privacy.js'

test('accepts speech text contained only inside a larger rendered public option', () => {
  assert.equal(
    hasResidualSpeechTextInHtml('<button data-testid="question-option-2">没有</button>', '有', ['没有']),
    false,
  )
})

test('detects a separate speech leak after removing every larger rendered public option', () => {
  assert.equal(
    hasResidualSpeechTextInHtml(
      '<button data-testid="question-option-2">没有</button><span data-private-transcript>有</span>',
      '有',
      ['没有'],
    ),
    true,
  )
})
