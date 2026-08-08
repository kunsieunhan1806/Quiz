import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  assertRuntimeMediaManifestClassifications,
  verifyRuntimeMediaAsset,
  type RuntimeMediaAsset,
  type RuntimeMediaRequest,
} from './course-content-media.js'

const asset: RuntimeMediaAsset = {
  id: 'hsk1-audio-course-01-01',
  sourcePath: 'course-media/hsk1/course/01-01.mp3',
  runtimePath: 'course-media/hsk1/course/01-01.mp3',
  sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
}

test('documents authenticated course APIs without claiming static media authentication', () => {
  const readme = readFileSync('README.md', 'utf8')
  assert.match(readme, /The course UI and content APIs require authentication\./u)
  assert.match(readme, /Static media URLs are served without authentication from the same origin\./u)
})

function request(overrides: Partial<RuntimeMediaRequest> = {}): RuntimeMediaRequest {
  return {
    get: async () => ({
      status: () => 200,
      headers: () => ({ 'content-type': 'audio/mpeg' }),
      body: async () => Buffer.from('hello'),
      dispose: async () => undefined,
    }),
    ...overrides,
  }
}

test('rejects an explicit reserved mock runtime id or destination classification', () => {
  for (const reserved of [
    { ...asset, id: 'hsk1-audio-workbook-16-01' },
    { ...asset, runtimePath: 'course-media/hsk1/workbook/16-01.mp3' },
    { ...asset, id: 'hsk1-audio-reserved-mock' },
    { ...asset, runtimePath: 'course-media/hsk1/reserved/mock.mp3' },
  ]) {
    assert.throws(
      () => assertRuntimeMediaManifestClassifications(Array.from({ length: 122 }, (_, index) => ({
        ...asset,
        id: index === 0 ? reserved.id : `hsk1-audio-course-01-${String(index + 1).padStart(3, '0')}`,
        runtimePath: index === 0 ? reserved.runtimePath : `course-media/hsk1/course/01-${String(index + 1).padStart(3, '0')}.mp3`,
      }))),
      /reserved mock classification/u,
    )
  }
})

test('bounds transport, body-read, and disposal failures to asset index and safe id', async () => {
  const secret = 'course-media/private-source-name.mp3'
  const cases: RuntimeMediaRequest[] = [
    request({ get: async () => { throw new Error(secret) } }),
    request({ get: async () => ({
      status: () => 200,
      headers: () => ({ 'content-type': 'audio/mpeg' }),
      body: async () => { throw new Error(secret) },
      dispose: async () => undefined,
    }) }),
    request({ get: async () => ({
      status: () => 200,
      headers: () => ({ 'content-type': 'audio/mpeg' }),
      body: async () => Buffer.from('hello'),
      dispose: async () => { throw new Error(secret) },
    }) }),
  ]

  for (const candidate of cases) {
    await assert.rejects(
      verifyRuntimeMediaAsset(candidate, 'http://127.0.0.1:8080', asset, 7),
      (cause: Error) => /^Runtime media asset 7 \(hsk1-audio-course-01-01\) failed (?:transport|body|disposal) classification$/u.test(cause.message)
        && !cause.message.includes(secret),
    )
  }
})
