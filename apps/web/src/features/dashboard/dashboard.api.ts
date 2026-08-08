import type { ApiErrorEnvelope, DashboardStats } from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'

export class DashboardApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = null,
    readonly requestId: string | null = null,
  ) {
    super(message)
  }
}

async function readError(response: Response): Promise<DashboardApiError> {
  try {
    const envelope = await response.json() as ApiErrorEnvelope
    return new DashboardApiError(
      response.status,
      envelope.error.code,
      envelope.error.message,
      envelope.error.details,
      envelope.error.requestId,
    )
  } catch {
    return new DashboardApiError(response.status, 'REQUEST_FAILED', 'Không thể hoàn tất yêu cầu.')
  }
}

async function loadStats(signal?: AbortSignal): Promise<DashboardStats> {
  let response: Response
  try {
    response = await authorizedFetch('/api/v1/users/me/stats', { signal }, useAuthStore())
  } catch (cause) {
    if (signal?.aborted) throw signal.reason ?? cause
    throw new DashboardApiError(0, 'NETWORK_ERROR', 'Không thể kết nối đến máy chủ.')
  }
  if (!response.ok) throw await readError(response)
  return response.json() as Promise<DashboardStats>
}

export const dashboardApi = { loadStats }
