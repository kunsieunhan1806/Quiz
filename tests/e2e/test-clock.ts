import type { APIRequestContext, APIResponse } from '@playwright/test'

const e2eTestClockSecret = 'hanzi-e2e-clock-gate-2026-isolated-only-8f4d2c'

export async function testClockFetch(
  request: APIRequestContext,
  url: string,
  now: string | Date,
  options: Parameters<APIRequestContext['fetch']>[1] = {},
): Promise<APIResponse> {
  const instant = now instanceof Date ? now.toISOString() : now
  const headers = Object.fromEntries(new Headers(options.headers).entries())
  headers['x-hanzi-test-now'] = instant
  headers['x-hanzi-test-clock-secret'] = e2eTestClockSecret
  return request.fetch(url, { ...options, headers })
}
