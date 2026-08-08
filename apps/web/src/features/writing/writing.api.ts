import type {
  ApiErrorEnvelope,
  RecordWritingAttemptInput,
  StudyAttemptResult,
} from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'
import { StudyApiError } from '../study/study.api'

async function readError(response: Response): Promise<StudyApiError> {
  try {
    const envelope = await response.json() as ApiErrorEnvelope
    return new StudyApiError(
      response.status,
      envelope.error.code,
      envelope.error.message,
      envelope.error.details,
      envelope.error.requestId,
    )
  } catch {
    return new StudyApiError(response.status, 'REQUEST_FAILED', 'Không thể hoàn tất yêu cầu. Vui lòng thử lại.')
  }
}

export const writingApi = {
  async recordAttempt(
    input: RecordWritingAttemptInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<StudyAttemptResult> {
    const headers = new Headers({
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey.toLowerCase(),
    })
    let response: Response
    try {
      response = await authorizedFetch('/api/v1/writing/attempts', {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
        signal,
      }, useAuthStore())
    } catch (cause) {
      if (signal?.aborted) throw signal.reason ?? cause
      if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
      throw new StudyApiError(0, 'NETWORK_ERROR', 'Không thể kết nối đến máy chủ. Vui lòng thử lại.')
    }

    if (!response.ok) throw await readError(response)
    return response.json() as Promise<StudyAttemptResult>
  },
}
