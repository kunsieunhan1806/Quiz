import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decksApi } from './decks.api'

const form = { title: 'Test', description: '', visibility: 'PRIVATE' as const, hskLevel: null, tags: [] }

describe('deck API cancellation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })))
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['listOwned', (signal: AbortSignal) => decksApi.listOwned(signal)],
    ['get', (signal: AbortSignal) => decksApi.get('deck-1', signal)],
    ['create', (signal: AbortSignal) => decksApi.create(form, signal)],
    ['update', (signal: AbortSignal) => decksApi.update('deck-1', form, signal)],
    ['replaceCards', (signal: AbortSignal) => decksApi.replaceCards('deck-1', [], signal)],
    ['remove', (signal: AbortSignal) => decksApi.remove('deck-1', signal)],
    ['copy', (signal: AbortSignal) => decksApi.copy('deck-1', signal)],
    ['explore', (signal: AbortSignal) => decksApi.explore({ page: 1 }, signal)],
  ])('passes the caller signal unchanged through %s', async (_name, request) => {
    const controller = new AbortController()

    await request(controller.signal)

    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.signal).toBe(controller.signal)
  })

  it('preserves the caller abort reason instead of converting it to a network error', async () => {
    const controller = new AbortController()
    const reason = new DOMException('Route changed', 'AbortError')
    let observedAbort = false
    vi.mocked(fetch).mockImplementationOnce((_input, init) => new Promise((_resolve, reject) => {
      expect(init?.signal).toBe(controller.signal)
      init?.signal?.addEventListener('abort', () => {
        observedAbort = true
        reject(init.signal?.reason)
      }, { once: true })
    }))

    const request = decksApi.get('deck-1', controller.signal)
    controller.abort(reason)

    await expect(request).rejects.toBe(reason)
    expect(observedAbort).toBe(true)
  })
})
