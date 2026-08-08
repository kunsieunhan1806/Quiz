import assert from 'node:assert/strict'
import test from 'node:test'
import { assertCoursePreSubmitPrivacy } from './course-content-privacy.js'

const canonicalSourcePaths = [
  'PDF Giáo trình Hán ngữ 1.pdf',
  'MP3 giáo trình HSK 1/01-1.mp3',
] as const

function privacyFailure(value: unknown): Error {
  try {
    assertCoursePreSubmitPrivacy(value, canonicalSourcePaths)
  } catch (cause) {
    assert.ok(cause instanceof Error)
    return cause
  }
  assert.fail('Expected the pre-submit payload to fail closed')
}

test('allows public identifiers, selected options, and an exact GRAMMAR teaching explanation', () => {
  assert.doesNotThrow(() => assertCoursePreSubmitPrivacy({
    courseId: 'hsk1',
    checkpointId: 'hsk1-checkpoint-01',
    questions: [{ selectedOptionId: '10000000-0000-4000-8000-000000000001' }],
    lesson: { steps: [{ type: 'GRAMMAR', explanation: 'Thanh ba đổi giọng khi đứng cạnh thanh ba.' }] },
    audio: [{ url: '/course-media/hsk1/course/02-10.mp3' }],
  }, canonicalSourcePaths, '/api/v1/courses/hsk1/lessons/hsk1-lesson-02'))
})

test('rejects nested private key aliases throughout arrays and objects', () => {
  for (const key of [
    'correct_option_id',
    'answer-key',
    'questionSnapshot',
    'source_card_id',
    'sourceDeck',
    'source_page',
    'sourcePath',
    'privateAnswer',
  ]) {
    assert.match(privacyFailure({ outer: [{ inner: { [key]: 'opaque' } }] }).message, /privacy audit rejected 1 finding/u)
  }
})

test('rejects forbidden substrings embedded in string values and nested JSON strings', () => {
  for (const value of [
    'prefix-correctOptionId-suffix',
    'prefix-answer_key-suffix',
    'prefix-questionSnapshot-suffix',
    'prefix-sourcePage-suffix',
    JSON.stringify({ nested: 'privateAnswerKey' }),
  ]) {
    assert.match(privacyFailure({ value }).message, /privacy audit rejected 1 finding/u)
  }
})

test('rejects Windows absolute paths, POSIX source roots, canonical source paths, and source filenames', () => {
  for (const value of [
    'C:\\private\\HSK1\\lesson.pdf',
    '/srv/private/HSK1/lesson.pdf',
    'MP3 giáo trình HSK 1/01-1.mp3',
    'prefix PDF Giáo trình Hán ngữ 1.pdf suffix',
  ]) {
    assert.match(privacyFailure({ value }).message, /privacy audit rejected 1 finding/u)
  }
})

test('allows explanation only on an object whose exact public type is GRAMMAR', () => {
  for (const value of [
    { type: 'grammar', explanation: 'not an exact public step' },
    { type: 'ASSESSMENT', explanation: 'assessment feedback' },
    { questions: [{ explanation: 'attempt feedback' }] },
    { type: 'GRAMMAR', nested: { explanation: 'not the grammar step field' } },
  ]) {
    assert.match(privacyFailure(value).message, /privacy audit rejected 1 finding/u)
  }
})

test('rejects a GRAMMAR-shaped explanation outside an exact serialized lesson step response', () => {
  for (const [route, value] of [
    ['/api/v1/courses/hsk1/lessons/hsk1-lesson-01/assessments', { attempt: { type: 'GRAMMAR', explanation: 'assessment leak' } }],
    ['/api/v1/course-assessments/opaque/answers/0', { type: 'GRAMMAR', explanation: 'answer leak' }],
    ['/api/v1/courses/hsk1/progress', { lesson: { steps: [{ type: 'GRAMMAR', explanation: 'progress leak' }] } }],
    ['/api/v1/courses/hsk1/lessons/hsk1-lesson-01', { type: 'GRAMMAR', explanation: 'wrong response location' }],
  ] as const) {
    assert.match(privacyFailureForRoute(value, route).message, /privacy audit rejected 1 finding/u)
  }
})

function privacyFailureForRoute(value: unknown, route: string): Error {
  try {
    assertCoursePreSubmitPrivacy(value, canonicalSourcePaths, route)
  } catch (cause) {
    assert.ok(cause instanceof Error)
    return cause
  }
  assert.fail('Expected the route-scoped pre-submit payload to fail closed')
}

test('reports only a bounded finding count without echoing the leaked key, value, or path', () => {
  const secret = 'STUDY_TEST_CLOCK_SECRET=must-not-leak'
  const error = privacyFailure({ sourcePath: `C:\\private\\${secret}` })
  assert.equal(error.message, 'Pre-submit course privacy audit rejected 2 findings')
  assert.equal(error.message.includes(secret), false)
  assert.equal(error.message.includes('sourcePath'), false)
  assert.equal(error.message.includes('C:\\private'), false)
})
