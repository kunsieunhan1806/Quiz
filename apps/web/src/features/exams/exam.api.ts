import type {
  ApiErrorEnvelope,
  ExamAnswerResponse,
  ExamAttemptResponse,
  ExamPlayResponse,
  ExamResultResponse,
  SaveExamAnswerInput,
  StartExamInput,
} from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'

export class ExamApiError extends Error {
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

async function readError(response: Response): Promise<ExamApiError> {
  try {
    const envelope = await response.json() as ApiErrorEnvelope
    return new ExamApiError(
      response.status,
      envelope.error.code,
      envelope.error.message,
      envelope.error.details,
      envelope.error.requestId,
    )
  } catch {
    return new ExamApiError(
      response.status,
      'REQUEST_FAILED',
      'Không thể hoàn tất yêu cầu. Vui lòng thử lại.',
    )
  }
}

async function request<T>(path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await authorizedFetch(path, { ...init, cache: 'no-store', signal }, useAuthStore())
  } catch (cause) {
    if (signal?.aborted) throw signal.reason ?? cause
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new ExamApiError(0, 'NETWORK_ERROR', 'Không thể kết nối đến máy chủ. Vui lòng thử lại.')
  }
  if (!response.ok) throw await readError(response)
  return response.json() as Promise<T>
}

function mutation(method: 'POST' | 'PUT', body: object, idempotencyKey: string): RequestInit {
  return {
    method,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey.toLowerCase(),
    },
    body: JSON.stringify(body),
  }
}

export const examApi = {
  start(input: StartExamInput, idempotencyKey: string, signal?: AbortSignal): Promise<ExamAttemptResponse> {
    return request('/api/v1/exams', mutation('POST', input, idempotencyKey), signal)
  },

  resume(attemptId: string, signal?: AbortSignal): Promise<ExamAttemptResponse> {
    return request(`/api/v1/exams/${encodeURIComponent(attemptId)}`, {}, signal)
  },

  saveAnswer(
    attemptId: string,
    questionIndex: number,
    input: SaveExamAnswerInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<ExamAnswerResponse> {
    return request(
      `/api/v1/exams/${encodeURIComponent(attemptId)}/answers/${questionIndex}`,
      mutation('PUT', input, idempotencyKey),
      signal,
    )
  },

  play(
    attemptId: string,
    questionIndex: number,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<ExamPlayResponse> {
    return request(
      `/api/v1/exams/${encodeURIComponent(attemptId)}/questions/${questionIndex}/play`,
      mutation('POST', {}, idempotencyKey),
      signal,
    )
  },

  submit(attemptId: string, idempotencyKey: string, signal?: AbortSignal): Promise<ExamResultResponse> {
    return request(
      `/api/v1/exams/${encodeURIComponent(attemptId)}/submit`,
      mutation('POST', {}, idempotencyKey),
      signal,
    )
  },

  result(attemptId: string, signal?: AbortSignal): Promise<ExamResultResponse> {
    return request(`/api/v1/exams/${encodeURIComponent(attemptId)}/result`, {}, signal)
  },
}
