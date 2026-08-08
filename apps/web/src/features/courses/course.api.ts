import type {
  ApiErrorEnvelope,
  CourseAssessmentAnswerResponse,
  CourseAssessmentAttemptResponse,
  CourseAssessmentResultResponse,
  CourseCatalogResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseProgressResponse,
  SaveCourseAssessmentAnswerInput,
  SaveLessonStepInput,
} from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'

export class CourseApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export function courseErrorMessage(code: string): string {
  switch (code) {
    case 'AUTH_REQUIRED': return 'Vui lòng đăng nhập để tiếp tục.'
    case 'COURSE_NOT_FOUND': return 'Không tìm thấy khóa học này.'
    case 'COURSE_LESSON_NOT_FOUND': return 'Không tìm thấy bài học này.'
    case 'COURSE_STEP_NOT_FOUND': return 'Không tìm thấy bước học này.'
    case 'COURSE_ENROLLMENT_NOT_FOUND': return 'Hãy bắt đầu khóa học trước khi lưu tiến độ.'
    case 'COURSE_PROGRESS_STALE': return 'Tiến độ bài học đã thay đổi. Hãy tải lại trước khi lưu.'
    case 'COURSE_ASSESSMENT_STALE': return 'Bài đánh giá đã thay đổi. Hãy tải lại trước khi lưu.'
    case 'COURSE_ASSESSMENT_SUBMITTED': return 'Bài đánh giá này đã được nộp.'
    case 'NETWORK_ERROR': return 'Không thể kết nối đến máy chủ. Vui lòng thử lại.'
    default: return 'Không thể hoàn tất yêu cầu. Vui lòng thử lại.'
  }
}

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await authorizedFetch(path, { ...init, cache: 'no-store', signal }, useAuthStore())
  } catch (cause) {
    if (signal?.aborted) throw signal.reason ?? cause
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new CourseApiError(0, 'NETWORK_ERROR', courseErrorMessage('NETWORK_ERROR'))
  }
  if (!response.ok) {
    let code = 'REQUEST_FAILED'
    try { code = (await response.json() as ApiErrorEnvelope).error.code } catch { /* status is sufficient */ }
    throw new CourseApiError(response.status, code, courseErrorMessage(code))
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

function mutation(method: 'POST' | 'PUT', body: object, idempotencyKey?: string): RequestInit {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (idempotencyKey) headers.set('idempotency-key', idempotencyKey.toLowerCase())
  return { method, headers, body: JSON.stringify(body) }
}

const coursePath = (courseId: string): string => `/api/v1/courses/${encodeURIComponent(courseId)}`

export const courseApi = {
  catalog: (signal?: AbortSignal): Promise<CourseCatalogResponse> => request('/api/v1/courses', {}, signal),
  get: (courseId: string, signal?: AbortSignal): Promise<CourseDetailResponse> => request(coursePath(courseId), {}, signal),
  lesson: (courseId: string, lessonId: string, signal?: AbortSignal): Promise<CourseLessonResponse> => request(`${coursePath(courseId)}/lessons/${encodeURIComponent(lessonId)}`, {}, signal),
  enroll: (courseId: string, signal?: AbortSignal): Promise<CourseProgressResponse> => request(`${coursePath(courseId)}/enrollment`, mutation('POST', {}), signal),
  progress: (courseId: string, signal?: AbortSignal): Promise<CourseProgressResponse> => request(`${coursePath(courseId)}/progress`, {}, signal),
  saveStep: (courseId: string, lessonId: string, stepId: string, input: SaveLessonStepInput, idempotencyKey: string, signal?: AbortSignal): Promise<CourseProgressResponse> => request(`${coursePath(courseId)}/lessons/${encodeURIComponent(lessonId)}/steps/${encodeURIComponent(stepId)}/progress`, mutation('PUT', input, idempotencyKey), signal),
  startAssessment: (courseId: string, lessonId: string, idempotencyKey: string, signal?: AbortSignal): Promise<CourseAssessmentAttemptResponse> => request(`${coursePath(courseId)}/lessons/${encodeURIComponent(lessonId)}/assessments`, mutation('POST', {}, idempotencyKey), signal),
  startCheckpointAssessment: (courseId: string, checkpointId: string, idempotencyKey: string, signal?: AbortSignal): Promise<CourseAssessmentAttemptResponse> => request(`${coursePath(courseId)}/checkpoints/${encodeURIComponent(checkpointId)}/assessments`, mutation('POST', {}, idempotencyKey), signal),
  saveAssessmentAnswer: (attemptId: string, questionIndex: number, input: SaveCourseAssessmentAnswerInput, idempotencyKey: string, signal?: AbortSignal): Promise<CourseAssessmentAnswerResponse> => request(`/api/v1/course-assessments/${encodeURIComponent(attemptId)}/answers/${questionIndex}`, mutation('PUT', input, idempotencyKey), signal),
  submitAssessment: (attemptId: string, idempotencyKey: string, signal?: AbortSignal): Promise<CourseAssessmentResultResponse> => request(`/api/v1/course-assessments/${encodeURIComponent(attemptId)}/submit`, mutation('POST', {}, idempotencyKey), signal),
  assessmentResult: (attemptId: string, signal?: AbortSignal): Promise<CourseAssessmentResultResponse> => request(`/api/v1/course-assessments/${encodeURIComponent(attemptId)}/result`, {}, signal),
}
