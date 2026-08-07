import assert from 'node:assert/strict'
import test from 'node:test'
import {
  collectContainingStringOccurrences,
  hasPrivateDomSubstring,
} from './exam-privacy.js'

test('finds private values embedded in ordinary and recursively nested JSON strings', () => {
  const target = '73000000-0000-4000-8000-000000000001'
  assert.deepEqual(collectContainingStringOccurrences({
    ordinary: `prefix:${target}:suffix`,
    nested: JSON.stringify({ deeper: `prefix:${target}:suffix` }),
    nestedKey: JSON.stringify({ [`prefix:${target}:suffix`]: true }),
  }, target), [
    { path: '$.ordinary', value: `prefix:${target}:suffix` },
    { path: '$.nested<json>.deeper', value: `prefix:${target}:suffix` },
    { path: '$.nestedKey<json>.<key>', value: `prefix:${target}:suffix` },
  ])
})

test('accepts speech text contained only in a larger public DOM text node', () => {
  assert.equal(
    hasPrivateDomSubstring([
      { path: '$.button[0].text[0]', value: '没有', publicExamText: true },
    ], '有'),
    false,
  )
})

test('detects identical larger text rendered again in a private DOM node', () => {
  assert.equal(
    hasPrivateDomSubstring([
      { path: '$.button[0].text[0]', value: '没有', publicExamText: true },
      { path: '$.span[0].text[0]', value: '没有', publicExamText: false },
    ], '有'),
    true,
  )
})
