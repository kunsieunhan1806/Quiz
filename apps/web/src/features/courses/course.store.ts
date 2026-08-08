import type {
  CourseAssessmentAnswerResponse,
  CourseAssessmentAttemptResponse,
  CourseAssessmentResultResponse,
  CourseCatalogResponse,
  CourseDetailResponse,
  CourseLessonResponse,
  CourseProgressResponse,
  SaveCourseAssessmentAnswerInput,
  SaveLessonStepInput,
  StudySessionDto,
} from '@hanzi/shared'
import { defineStore } from 'pinia'
import { onScopeDispose, ref, watch } from 'vue'
import { useAuthStore } from '../auth/auth.store'
import { studyApi } from '../study/study.api'
import { CourseApiError, courseApi } from './course.api'
import { CourseSyncConflict, createCourseSyncQueue, type CourseProgressOperation } from './course-sync-queue'

export class CourseContextInvalidated extends Error {
  readonly code = 'COURSE_CONTEXT_INVALIDATED'
  constructor(readonly cause?: unknown) { super('COURSE_CONTEXT_INVALIDATED') }
}

export class CourseSessionError extends Error {
  constructor(readonly code: 'COURSE_SESSION_START_FAILED' | 'COURSE_SESSION_COMPLETE_FAILED') {
    super(code === 'COURSE_SESSION_START_FAILED'
      ? 'Không thể bắt đầu phiên học. Vui lòng thử lại.'
      : 'Không thể kết thúc phiên học. Vui lòng thử lại.')
  }
}

type UserContext = { generation: number; userId: string }
type Queue = ReturnType<typeof createCourseSyncQueue>

function isAbort(cause: unknown): boolean { return cause instanceof DOMException && cause.name === 'AbortError' }
function offline(cause: unknown): boolean { return cause instanceof CourseApiError && cause.status === 0 }

export const useCourseStore = defineStore('courses', () => {
  const auth = useAuthStore()
  const catalog = ref<CourseCatalogResponse['courses']>([])
  const course = ref<CourseDetailResponse | null>(null)
  const lesson = ref<CourseLessonResponse | null>(null)
  const progress = ref<CourseProgressResponse | null>(null)
  const assessment = ref<CourseAssessmentAttemptResponse | null>(null)
  const assessmentResult = ref<CourseAssessmentResultResponse | null>(null)
  const courseSession = ref<StudySessionDto | null>(null)
  const syncStatus = ref<'IDLE' | 'PENDING' | 'SAVED'>('IDLE')
  const loading = ref(false)
  const error = ref<string | null>(null)
  const ownerId = ref(auth.user?.id ?? null)

  let generation = 0
  let queue: Queue | null = null
  let queueCourseId: string | null = null
  let onlineListener: (() => void) | null = null
  let sessionCompletion: { id: string; generation: number; promise: Promise<StudySessionDto> } | null = null
  let sessionStart: { generation: number; promise: Promise<StudySessionDto> } | null = null
  let sessionCompleted = false
  let sessionGeneration = 0
  let courseRequestVersion = 0
  let courseController: AbortController | null = null
  let progressRequestVersion = 0
  let progressController: AbortController | null = null
  let lessonRequestVersion = 0
  let lessonController: AbortController | null = null
  let assessmentStartGeneration = 0
  let assessmentStartController: AbortController | null = null
  let assessmentMutationGeneration = 0
  let assessmentAnswerTail: Promise<void> = Promise.resolve()
  const controllers = new Set<AbortController>()

  function refreshLoading(): void {
    loading.value = [...controllers].some((controller) => !controller.signal.aborted)
  }

  function invalidateAssessmentStart(): void {
    assessmentStartGeneration += 1
    assessmentStartController?.abort(new CourseContextInvalidated())
    assessmentStartController = null
    refreshLoading()
  }

  function invalidateAssessmentMutations(): void {
    assessmentMutationGeneration += 1
    assessmentAnswerTail = Promise.resolve()
  }

  function context(): UserContext {
    const userId = auth.user?.id
    if (!userId || userId !== ownerId.value) throw new CourseContextInvalidated()
    return { generation, userId }
  }
  function current(value: UserContext): boolean {
    return value.generation === generation && value.userId === ownerId.value && value.userId === auth.user?.id
  }
  function assertCurrent(value: UserContext, cause?: unknown): void {
    if (!current(value)) throw new CourseContextInvalidated(cause)
  }
  function assertActive(value: UserContext, signal: AbortSignal): void {
    if (!current(value) || signal.aborted) throw new CourseContextInvalidated(signal.reason)
  }
  function clearMemory(): void {
    catalog.value = []; course.value = null; lesson.value = null; progress.value = null
    assessment.value = null; assessmentResult.value = null; courseSession.value = null; syncStatus.value = 'IDLE'
    loading.value = false; error.value = null; sessionCompletion = null; sessionStart = null; sessionCompleted = false; sessionGeneration += 1
    invalidateAssessmentMutations()
    queue = null; queueCourseId = null
  }
  function removeOnlineListener(): void {
    if (onlineListener && typeof window !== 'undefined') window.removeEventListener('online', onlineListener)
    onlineListener = null
  }
  function reset(): void {
    generation += 1
    courseRequestVersion += 1
    progressRequestVersion += 1
    lessonRequestVersion += 1
    courseController?.abort(new CourseContextInvalidated())
    courseController = null
    progressController?.abort(new CourseContextInvalidated())
    progressController = null
    lessonController?.abort(new CourseContextInvalidated())
    lessonController = null
    invalidateAssessmentStart()
    for (const controller of controllers) controller.abort(new CourseContextInvalidated())
    controllers.clear()
    removeOnlineListener()
    clearMemory()
    ownerId.value = auth.user?.id ?? null
  }

  watch(() => auth.user?.id ?? null, (userId) => { if (userId !== ownerId.value) reset() }, { flush: 'sync' })
  onScopeDispose(reset)

  async function run<T>(operation: (signal: AbortSignal, value: UserContext) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const value = context()
    const controller = new AbortController()
    const abort = (): void => { controller.abort(signal?.reason); refreshLoading() }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    controllers.add(controller); refreshLoading(); error.value = null
    try {
      const result = await operation(controller.signal, value)
      assertActive(value, controller.signal)
      return result
    } catch (cause) {
      if (cause instanceof CourseContextInvalidated) throw cause
      if (!current(value) || controller.signal.aborted || isAbort(cause)) throw new CourseContextInvalidated(cause)
      error.value = cause instanceof Error ? cause.message : 'Không thể hoàn tất yêu cầu. Vui lòng thử lại.'
      throw cause
    } finally {
      controllers.delete(controller)
      signal?.removeEventListener('abort', abort)
      if (current(value)) refreshLoading()
    }
  }

  function ensureQueue(courseId: string, value = context()): Queue {
    assertCurrent(value)
    if (queue && queueCourseId === courseId) return queue
    queue = createCourseSyncQueue(localStorage, value.userId, courseId)
    queueCourseId = courseId
    syncStatus.value = queue.read().length > 0 ? 'PENDING' : 'IDLE'
    removeOnlineListener()
    if (typeof window !== 'undefined') {
      const listener = (): void => {
        if (!current(value) || queueCourseId !== courseId) return
        void flushPending(courseId).catch(() => undefined)
      }
      window.addEventListener('online', listener)
      onlineListener = listener
    }
    if (queue.read().length > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
      queueMicrotask(() => {
        if (!current(value) || queueCourseId !== courseId) return
        void flushPending(courseId).catch(() => undefined)
      })
    }
    return queue
  }

  async function loadCatalog(signal?: AbortSignal): Promise<CourseCatalogResponse> {
    return run(async (requestSignal, value) => {
      const result = await courseApi.catalog(requestSignal); assertActive(value, requestSignal); catalog.value = result.courses; return result
    }, signal)
  }
  async function loadCourse(courseId: string, signal?: AbortSignal): Promise<CourseDetailResponse> {
    const requestVersion = ++courseRequestVersion
    courseController?.abort(new CourseContextInvalidated())
    const requestController = new AbortController(); courseController = requestController
    const abort = (): void => requestController.abort(signal?.reason)
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true })
    return run(async (requestSignal, value) => {
      const result = await courseApi.get(courseId, requestSignal)
      assertActive(value, requestSignal)
      if (requestVersion !== courseRequestVersion || courseController !== requestController || result.courseId !== courseId) throw new CourseContextInvalidated()
      course.value = result; ensureQueue(courseId, value); return result
    }, requestController.signal).finally(() => {
      signal?.removeEventListener('abort', abort)
      if (courseController === requestController) courseController = null
    })
  }
  async function loadProgress(courseId: string, signal?: AbortSignal): Promise<CourseProgressResponse> {
    const requestVersion = ++progressRequestVersion
    progressController?.abort(new CourseContextInvalidated())
    const requestController = new AbortController()
    progressController = requestController
    const abort = (): void => requestController.abort(signal?.reason)
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    return run(async (requestSignal, value) => {
      const result = await courseApi.progress(courseId, requestSignal); assertActive(value, requestSignal)
      if (requestVersion !== progressRequestVersion || progressController !== requestController || result.courseId !== courseId) throw new CourseContextInvalidated()
      progress.value = result; ensureQueue(courseId, value); return result
    }, requestController.signal).finally(() => {
      signal?.removeEventListener('abort', abort)
      if (progressController === requestController) progressController = null
    })
  }
  function clearAssessment(): void { invalidateAssessmentStart(); invalidateAssessmentMutations(); assessment.value = null; assessmentResult.value = null }
  function clearProgress(courseId?: string): void {
    if (!courseId || progress.value?.courseId === courseId) progress.value = null
  }
  async function loadLesson(courseId: string, lessonId: string, signal?: AbortSignal): Promise<CourseLessonResponse> {
    const requestVersion = ++lessonRequestVersion
    lessonController?.abort(new CourseContextInvalidated())
    const requestController = new AbortController(); lessonController = requestController
    const abort = (): void => requestController.abort(signal?.reason)
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true })
    clearAssessment(); lesson.value = null
    return run(async (requestSignal, value) => {
      const result = await courseApi.lesson(courseId, lessonId, requestSignal); assertActive(value, requestSignal)
      if (requestVersion !== lessonRequestVersion || lessonController !== requestController || result.courseId !== courseId || result.lesson.id !== lessonId) throw new CourseContextInvalidated()
      lesson.value = result; return result
    }, requestController.signal).finally(() => { signal?.removeEventListener('abort', abort); if (lessonController === requestController) lessonController = null })
  }
  async function enroll(courseId: string, signal?: AbortSignal): Promise<CourseProgressResponse> {
    const requestVersion = ++progressRequestVersion
    progressController?.abort(new CourseContextInvalidated())
    const requestController = new AbortController(); progressController = requestController
    const abort = (): void => requestController.abort(signal?.reason)
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true })
    return run(async (requestSignal, value) => {
      const result = await courseApi.enroll(courseId, requestSignal); assertActive(value, requestSignal)
      if (requestVersion !== progressRequestVersion || progressController !== requestController || result.courseId !== courseId) throw new CourseContextInvalidated()
      progress.value = result; ensureQueue(courseId, value); return result
    }, requestController.signal).finally(() => {
      signal?.removeEventListener('abort', abort)
      if (progressController === requestController) progressController = null
    })
  }
  async function startCourseSession(signal?: AbortSignal): Promise<StudySessionDto> {
    if (courseSession.value && !sessionCompleted) return courseSession.value
    if (sessionStart?.generation === sessionGeneration) return sessionStart.promise
    const expectedGeneration = sessionGeneration
    const request = run(async (requestSignal, value) => {
      let result: StudySessionDto
      try { result = await studyApi.startSession({ mode: 'COURSE', deckId: null }, requestSignal) } catch (cause) {
        if (isAbort(cause)) throw cause
        throw new CourseSessionError('COURSE_SESSION_START_FAILED')
      }
      assertActive(value, requestSignal)
      if (expectedGeneration !== sessionGeneration || result.userId !== value.userId || result.mode !== 'COURSE' || result.deckId !== null) throw new CourseContextInvalidated()
      courseSession.value = result; sessionCompleted = false; return result
    }, signal)
    const invalidate = (): void => {
      if (sessionStart?.promise === request) { sessionGeneration += 1; sessionStart = null }
    }
    signal?.addEventListener('abort', invalidate, { once: true })
    sessionStart = { generation: expectedGeneration, promise: request }
    return request.finally(() => {
      signal?.removeEventListener('abort', invalidate)
      if (sessionStart?.promise === request) sessionStart = null
    })
  }
  function abandonCourseSession(expectedId?: string): void {
    if (expectedId && courseSession.value?.id !== expectedId) return
    sessionGeneration += 1
    sessionStart = null
    if (!expectedId || courseSession.value?.id === expectedId) {
      courseSession.value = null
      sessionCompleted = false
      sessionCompletion = null
    }
  }
  function completeCourseSession(expectedSessionId: string, signal?: AbortSignal): Promise<StudySessionDto | null> {
    if (!courseSession.value || courseSession.value.id !== expectedSessionId) return Promise.reject(new CourseContextInvalidated())
    if (sessionCompleted) return Promise.resolve(courseSession.value)
    const sessionId = courseSession.value.id
    const expectedGeneration = sessionGeneration
    if (sessionCompletion) return sessionCompletion.id === sessionId && sessionCompletion.generation === expectedGeneration ? sessionCompletion.promise : Promise.reject(new CourseContextInvalidated())
    const request = run(async (requestSignal, value) => {
      let result: StudySessionDto
      try { result = await studyApi.completeSession(sessionId, { completedItems: 0 }, requestSignal) } catch (cause) {
        if (isAbort(cause)) throw cause
        throw new CourseSessionError('COURSE_SESSION_COMPLETE_FAILED')
      }
      assertActive(value, requestSignal)
      if (sessionGeneration !== expectedGeneration || courseSession.value?.id !== sessionId || result.id !== sessionId || result.userId !== value.userId) throw new CourseContextInvalidated()
      sessionCompleted = true; courseSession.value = result; return result
    }, signal).finally(() => { if (sessionCompletion?.promise === request) sessionCompletion = null })
    sessionCompletion = { id: sessionId, generation: expectedGeneration, promise: request }
    return request
  }
  function queuedOperation(courseId: string, lessonId: string, stepId: string, input: SaveLessonStepInput, idempotencyKey: string): CourseProgressOperation {
    const { expectedRevision, ...body } = input
    return { courseId, lessonId, stepId, expectedRevision, body, idempotencyKey: idempotencyKey.toLowerCase(), createdAt: new Date().toISOString() }
  }
  async function saveStep(courseId: string, lessonId: string, stepId: string, input: SaveLessonStepInput, signal?: AbortSignal): Promise<CourseProgressResponse | null> {
    const value = context(); const activeQueue = ensureQueue(courseId, value); const key = crypto.randomUUID().toLowerCase()
    if (activeQueue.read().length > 0) {
      activeQueue.enqueue(queuedOperation(courseId, lessonId, stepId, input, key))
      syncStatus.value = 'PENDING'
      if (typeof navigator !== 'undefined' && !navigator.onLine) return null
      try { await flushPending(courseId, signal); return progress.value } catch (cause) {
        if (current(value) && offline(cause)) { error.value = null; syncStatus.value = 'PENDING'; return null }
        throw cause
      }
    }
    try {
      return await run(async (requestSignal, requestContext) => {
        const result = await courseApi.saveStep(courseId, lessonId, stepId, input, key, requestSignal)
        assertActive(requestContext, requestSignal)
        if (result.courseId !== courseId) throw new CourseContextInvalidated()
        progress.value = result; return result
      }, signal)
    } catch (cause) {
      if (!current(value)) throw cause
      if (offline(cause)) { activeQueue.enqueue(queuedOperation(courseId, lessonId, stepId, input, key)); error.value = null; syncStatus.value = 'PENDING'; return null }
      throw cause
    }
  }
  async function flushPending(courseId = queueCourseId ?? course.value?.courseId, signal?: AbortSignal): Promise<{ sent: number; remaining: number }> {
    if (!courseId) return { sent: 0, remaining: 0 }
    const value = context(); const activeQueue = ensureQueue(courseId, value)
    return run(async (requestSignal, requestContext) => activeQueue.flush(async (entry) => {
      assertActive(requestContext, requestSignal)
      try {
        const result = await courseApi.saveStep(entry.courseId, entry.lessonId, entry.stepId, { expectedRevision: entry.expectedRevision, ...entry.body }, entry.idempotencyKey, requestSignal)
        assertActive(requestContext, requestSignal)
        if (result.courseId !== entry.courseId) throw new CourseContextInvalidated()
        progress.value = result
        const lessonProgress = result.lessons.find((item) => item.lessonId === entry.lessonId)
        if (!lessonProgress) throw new CourseSyncConflict()
        return lessonProgress.revision
      } catch (cause) {
        if (cause instanceof CourseApiError && cause.code === 'COURSE_PROGRESS_STALE') throw new CourseSyncConflict()
        throw cause
      }
    }), signal).then((result) => { syncStatus.value = result.remaining > 0 ? 'PENDING' : 'SAVED'; return result })
  }
  async function startAssessmentTarget(courseId: string, target: { kind: 'LESSON'; id: string } | { kind: 'CHECKPOINT'; id: string }, signal?: AbortSignal): Promise<CourseAssessmentAttemptResponse> {
    invalidateAssessmentStart()
    invalidateAssessmentMutations()
    const requestGeneration = assessmentStartGeneration
    const requestController = new AbortController()
    assessmentStartController = requestController
    const abort = (): void => { requestController.abort(signal?.reason); refreshLoading() }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    return run(async (requestSignal, value) => {
      const result = target.kind === 'LESSON'
        ? await courseApi.startAssessment(courseId, target.id, crypto.randomUUID().toLowerCase(), requestSignal)
        : await courseApi.startCheckpointAssessment(courseId, target.id, crypto.randomUUID().toLowerCase(), requestSignal)
      assertActive(value, requestSignal)
      const targetMatches = target.kind === 'LESSON'
        ? result.kind === 'LESSON' && result.lessonId === target.id && result.checkpointId === null
        : result.kind === 'CHECKPOINT' && result.checkpointId === target.id && result.lessonId === null
      if (requestController.signal.aborted || assessmentStartGeneration !== requestGeneration || assessmentStartController !== requestController || result.courseId !== courseId || !targetMatches) throw new CourseContextInvalidated()
      assessment.value = result; assessmentResult.value = null; return result
    }, requestController.signal).finally(() => {
      signal?.removeEventListener('abort', abort)
      if (assessmentStartController === requestController) assessmentStartController = null
      refreshLoading()
    })
  }
  function startAssessment(courseId: string, lessonId: string, signal?: AbortSignal): Promise<CourseAssessmentAttemptResponse> {
    return startAssessmentTarget(courseId, { kind: 'LESSON', id: lessonId }, signal)
  }
  function startCheckpointAssessment(courseId: string, checkpointId: string, signal?: AbortSignal): Promise<CourseAssessmentAttemptResponse> {
    return startAssessmentTarget(courseId, { kind: 'CHECKPOINT', id: checkpointId }, signal)
  }
  async function loadAssessmentResult(attemptId: string, signal?: AbortSignal): Promise<CourseAssessmentResultResponse> {
    const expectedGeneration = assessmentMutationGeneration
    return run(async (requestSignal, value) => {
      let result: CourseAssessmentResultResponse
      try {
        result = await courseApi.assessmentResult(attemptId, requestSignal)
      } catch (cause) {
        if (assessmentMutationGeneration !== expectedGeneration) throw new CourseContextInvalidated(cause)
        throw cause
      }
      assertActive(value, requestSignal)
      if (assessmentMutationGeneration !== expectedGeneration || result.attemptId !== attemptId) throw new CourseContextInvalidated()
      assessmentResult.value = result
      return result
    }, signal)
  }
  function saveAssessmentAnswer(attemptId: string, questionIndex: number, input: SaveCourseAssessmentAnswerInput, signal?: AbortSignal): Promise<CourseAssessmentAnswerResponse> {
    const value = context()
    const expectedAssessmentGeneration = assessmentMutationGeneration
    if (assessment.value?.attemptId !== attemptId) return Promise.reject(new CourseContextInvalidated())
    const execute = async (): Promise<CourseAssessmentAnswerResponse> => {
      assertCurrent(value)
      if (assessmentMutationGeneration !== expectedAssessmentGeneration || assessment.value?.attemptId !== attemptId) throw new CourseContextInvalidated()
      const latestInput = { ...input, expectedRevision: assessment.value.revision }
      return run(async (requestSignal, requestContext) => {
        const result = await courseApi.saveAssessmentAnswer(attemptId, questionIndex, latestInput, crypto.randomUUID().toLowerCase(), requestSignal)
        assertActive(requestContext, requestSignal)
        if (assessmentMutationGeneration !== expectedAssessmentGeneration || assessment.value?.attemptId !== attemptId) throw new CourseContextInvalidated()
        assessment.value.revision = result.revision
        const question = assessment.value.questions[questionIndex]
        if (question) { question.selectedOptionId = result.selectedOptionId; question.revision = result.revision }
        return result
      }, signal)
    }
    const request = assessmentAnswerTail.catch(() => undefined).then(execute)
    assessmentAnswerTail = request.then(() => undefined, () => undefined)
    return request
  }
  async function submitAssessment(attemptId: string, expectedSessionId: string, signal?: AbortSignal): Promise<CourseAssessmentResultResponse> {
    const result = await run(async (requestSignal, value) => {
      const submitted = await courseApi.submitAssessment(attemptId, crypto.randomUUID().toLowerCase(), requestSignal)
      assertActive(value, requestSignal); if (assessment.value?.attemptId !== attemptId || submitted.attemptId !== attemptId) throw new CourseContextInvalidated(); invalidateAssessmentMutations(); assessmentResult.value = submitted; return submitted
    }, signal)
    await completeCourseSession(expectedSessionId, signal)
    return result
  }

  return { catalog, course, lesson, progress, assessment, assessmentResult, courseSession, syncStatus, loading, error, loadCatalog, loadCourse, loadProgress, loadLesson, enroll, startCourseSession, completeCourseSession, abandonCourseSession, clearAssessment, clearProgress, saveStep, startAssessment, startCheckpointAssessment, loadAssessmentResult, saveAssessmentAnswer, submitAssessment, flushPending, reset }
})
