import type {
  AnswerDeckQuizInput,
  ApiErrorEnvelope,
  CompleteStudySessionInput,
  CreateDeckQuizInput,
  CreateDeckQuizResult,
  DueReviewQuery,
  DueReviewResponse,
  QuizAnswerResult,
  RateCardInput,
  RateCardResult,
  RecordFlashcardAttemptInput,
  StartStudySessionInput,
  StudyMode,
  StudyAttemptResult,
  StudySessionDto,
} from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'

export class StudyApiError extends Error {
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

type RequestOptions = {
  keepalive?: boolean
  onAuthorization?: (accessToken: string | null) => void
}

type MutableAuthorization = { value: string | null }
export type CourseStartStudySessionInput = { mode: 'COURSE'; deckId: null }
type StandardStartStudySessionInput = Omit<StartStudySessionInput, 'mode' | 'deckId'> & {
  mode: Exclude<StudyMode, 'COURSE'>
  deckId?: StartStudySessionInput['deckId']
}
type StartSessionInput = StandardStartStudySessionInput | CourseStartStudySessionInput

export type AcceptedSessionCleanup = Readonly<{
  complete(completedItems: number): void
  release(): void
  isReleased(): boolean
}>
export type AcceptedSessionHandler = (
  session: StudySessionDto,
  cleanup: AcceptedSessionCleanup,
) => void

async function request<T>(
  path: string,
  init: RequestInit = {},
  signal?: AbortSignal,
  options: RequestOptions = {},
): Promise<T> {
  const auth = useAuthStore()
  let response: Response
  try {
    response = await authorizedFetch(path, {
      ...init,
      cache: 'no-store',
      keepalive: options.keepalive,
      signal,
    }, auth, options.onAuthorization)
  } catch (cause) {
    if (signal?.aborted) throw signal.reason ?? cause
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new StudyApiError(0, 'NETWORK_ERROR', 'Không thể kết nối đến máy chủ. Vui lòng thử lại.')
  }

  if (!response.ok) throw await readError(response)
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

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

function post(body: object, idempotencyKey?: string): RequestInit {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (idempotencyKey) headers.set('idempotency-key', idempotencyKey.toLowerCase())
  return {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }
}

function createAcceptedSessionCleanup(
  sessionId: string,
  authorization: MutableAuthorization,
): AcceptedSessionCleanup {
  let available = true

  const release = (): void => {
    available = false
    authorization.value = null
  }

  const complete = (completedItems: number): void => {
    if (!available) return
    available = false
    try {
      const headers = new Headers({ 'content-type': 'application/json' })
      if (authorization.value) headers.set('Authorization', `Bearer ${authorization.value}`)
      const requestInit: RequestInit = {
        method: 'POST',
        headers,
        body: JSON.stringify({ completedItems }),
        credentials: 'omit',
        cache: 'no-store',
        keepalive: true,
      }
      void fetch(
        `/api/v1/study/sessions/${encodeURIComponent(sessionId)}/complete`,
        requestInit,
      ).catch(() => undefined)
    } catch {
      // Best-effort cleanup must never publish or interfere with the current session.
    } finally {
      authorization.value = null
    }
  }

  return Object.freeze({
    complete,
    release,
    isReleased: () => !available && authorization.value === null,
  })
}

export const studyApi = {
  async startSession(
    input: StartSessionInput,
    signal?: AbortSignal,
    onAccepted?: AcceptedSessionHandler,
  ): Promise<StudySessionDto> {
    const acceptedAuthorization: MutableAuthorization = { value: null }
    const result = await request<StudySessionDto>('/api/v1/study/sessions', post(input), signal, {
      onAuthorization: (accessToken) => { acceptedAuthorization.value = accessToken },
    })
    if (onAccepted) {
      const cleanup = createAcceptedSessionCleanup(result.id, acceptedAuthorization)
      try {
        onAccepted(result, cleanup)
      } catch (cause) {
        cleanup.release()
        throw cause
      }
    } else {
      acceptedAuthorization.value = null
    }
    return result
  },

  completeSession(
    sessionId: string,
    input: CompleteStudySessionInput,
    signal?: AbortSignal,
    options?: RequestOptions,
  ): Promise<StudySessionDto> {
    return request(
      `/api/v1/study/sessions/${encodeURIComponent(sessionId)}/complete`,
      post(input),
      signal,
      options,
    )
  },

  recordFlashcardAttempt(
    input: RecordFlashcardAttemptInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<StudyAttemptResult> {
    return request('/api/v1/study/attempts', post(input, idempotencyKey), signal)
  },

  rateCard(
    cardId: string,
    input: RateCardInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<RateCardResult> {
    return request(
      `/api/v1/review/${encodeURIComponent(cardId)}/rate`,
      post(input, idempotencyKey),
      signal,
    )
  },

  loadDue(query: DueReviewQuery = {}, signal?: AbortSignal): Promise<DueReviewResponse> {
    const search = new URLSearchParams()
    if (query.deckId) search.set('deckId', query.deckId)
    if (query.limit !== undefined) search.set('limit', String(query.limit))
    const suffix = search.size > 0 ? `?${search.toString()}` : ''
    return request(`/api/v1/review/due${suffix}`, {}, signal)
  },

  startQuiz(
    input: CreateDeckQuizInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CreateDeckQuizResult> {
    return request('/api/v1/study/quiz', post(input, idempotencyKey), signal)
  },

  answerQuiz(
    input: AnswerDeckQuizInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<QuizAnswerResult> {
    return request('/api/v1/study/quiz/answer', post(input, idempotencyKey), signal)
  },
}
