import type { APIRequestContext, APIResponse } from '@playwright/test'

const e2eTestClockSecret = 'hanzi-e2e-clock-gate-2026-isolated-only-8f4d2c'

export function testClockHeaders(
  now: string | Date,
  baseHeaders: Record<string, string> = {},
): Record<string, string> {
  const instant = now instanceof Date ? now.toISOString() : now
  return {
    ...baseHeaders,
    'x-hanzi-test-now': instant,
    'x-hanzi-test-clock-secret': e2eTestClockSecret,
  }
}

export async function testClockFetch(
  request: APIRequestContext,
  url: string,
  now: string | Date,
  options: Parameters<APIRequestContext['fetch']>[1] = {},
): Promise<APIResponse> {
  const headers = Object.fromEntries(new Headers(options.headers).entries())
  return request.fetch(url, { ...options, headers: testClockHeaders(now, headers) })
}
