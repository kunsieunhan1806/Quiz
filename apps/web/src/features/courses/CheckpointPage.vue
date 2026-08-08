<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import { useAuthStore } from '../auth/auth.store'
import { CourseApiError } from './course.api'
import { CourseContextInvalidated, useCourseStore } from './course.store'
import LessonAssessmentStep from './components/LessonAssessmentStep.vue'

const route = useRoute()
const auth = useAuthStore()
const store = useCourseStore()
const pageError = ref<string | null>(null)
const actionError = ref<string | null>(null)
let alive = true
let generation = 0
let controller: AbortController | null = null
let ownedSessionId: string | null = null

const courseId = computed(() => String(route.params.courseId))
const checkpointId = computed(() => String(route.params.checkpointId))
const checkpoint = computed(() => store.course?.courseId === courseId.value
  ? store.course.checkpoints.find((item) => item.id === checkpointId.value) ?? null
  : null)
const summary = computed(() => store.progress?.courseId === courseId.value
  ? store.progress.checkpoints.find((item) => item.checkpointId === checkpointId.value) ?? null
  : null)
const currentAssessment = computed(() => store.assessment?.courseId === courseId.value
  && store.assessment.kind === 'CHECKPOINT'
  && store.assessment.checkpointId === checkpointId.value
  ? store.assessment
  : null)
const currentResult = computed(() => {
  const result = store.assessmentResult
  const expectedAttemptId = currentAssessment.value?.attemptId ?? summary.value?.latestSubmittedAttemptId
  return expectedAttemptId && result?.attemptId === expectedAttemptId ? result : null
})
const coveredLessons = computed(() => {
  const byId = new Map(store.course?.lessons.map((lesson) => [lesson.id, lesson]) ?? [])
  return (checkpoint.value?.lessonIds ?? [])
    .map((lessonId) => byId.get(lessonId))
    .filter((lesson): lesson is NonNullable<typeof lesson> => Boolean(lesson))
    .toSorted((left, right) => left.order - right.order)
})
const weakLessons = computed(() => {
  const weakIds = new Set(currentResult.value?.questions
    .filter((question) => !question.isCorrect && question.lessonId)
    .map((question) => question.lessonId!) ?? [])
  return coveredLessons.value.filter((lesson) => weakIds.has(lesson.id))
})

type Workspace = { generation: number; userId: string | null; courseId: string; checkpointId: string }
type Action = Workspace & { sessionId: string | null; attemptId: string | null }
function workspace(): Workspace { return { generation, userId: auth.user?.id ?? null, courseId: courseId.value, checkpointId: checkpointId.value } }
function workspaceCurrent(expected: Workspace): boolean {
  return alive && generation === expected.generation && auth.user?.id === expected.userId && courseId.value === expected.courseId && checkpointId.value === expected.checkpointId
}
function action(): Action { return { ...workspace(), sessionId: ownedSessionId, attemptId: currentAssessment.value?.attemptId ?? null } }
function actionCurrent(expected: Action): boolean {
  return workspaceCurrent(expected) && ownedSessionId === expected.sessionId && (expected.attemptId === null || currentAssessment.value?.attemptId === expected.attemptId)
}
function discarded(cause: unknown): boolean {
  return cause instanceof CourseContextInvalidated || (cause instanceof Error && cause.name === 'AbortError')
}

async function load(): Promise<void> {
  generation += 1
  const expected = workspace()
  controller?.abort()
  if (ownedSessionId) store.abandonCourseSession(ownedSessionId)
  ownedSessionId = null
  store.clearAssessment()
  const request = new AbortController()
  controller = request
  pageError.value = null
  actionError.value = null
  try {
    await store.loadCourse(expected.courseId, request.signal)
    if (!workspaceCurrent(expected)) throw new CourseContextInvalidated()
    if (!store.course?.checkpoints.some((item) => item.id === expected.checkpointId)) {
      pageError.value = 'Không tìm thấy checkpoint này. Vui lòng thử tải lại.'
      return
    }
    try {
      await store.loadProgress(expected.courseId, request.signal)
    } catch (cause) {
      if (cause instanceof CourseApiError && cause.code === 'COURSE_ENROLLMENT_NOT_FOUND') await store.enroll(expected.courseId, request.signal)
      else throw cause
    }
    if (!workspaceCurrent(expected)) throw new CourseContextInvalidated()
    const latestAttemptId = store.progress?.checkpoints.find((item) => item.checkpointId === expected.checkpointId)?.latestSubmittedAttemptId
    if (latestAttemptId) await store.loadAssessmentResult(latestAttemptId, request.signal)
  } catch (cause) {
    if (workspaceCurrent(expected) && !request.signal.aborted && !discarded(cause)) pageError.value = 'Không thể tải checkpoint. Vui lòng thử lại.'
  }
}

async function startAssessment(): Promise<void> {
  const expectedWorkspace = workspace()
  actionError.value = null
  try {
    const session = await store.startCourseSession(controller?.signal)
    if (!workspaceCurrent(expectedWorkspace)) throw new CourseContextInvalidated()
    ownedSessionId = session.id
    const expected = action()
    const started = await store.startCheckpointAssessment(expected.courseId, expected.checkpointId, controller?.signal)
    if (!actionCurrent({ ...expected, attemptId: started.attemptId })) throw new CourseContextInvalidated()
  } catch (cause) {
    if (workspaceCurrent(expectedWorkspace) && !discarded(cause)) actionError.value = 'Không thể bắt đầu checkpoint.'
    if (!currentAssessment.value && ownedSessionId) {
      store.abandonCourseSession(ownedSessionId)
      ownedSessionId = null
    }
  }
}

async function answer(index: number, optionId: string): Promise<void> {
  const expected = action()
  if (!expected.attemptId) return
  actionError.value = null
  try {
    await store.saveAssessmentAnswer(expected.attemptId, index, { expectedRevision: currentAssessment.value?.revision ?? 0, selectedOptionId: optionId }, controller?.signal)
  } catch (cause) {
    if (actionCurrent(expected) && !discarded(cause)) actionError.value = 'Không thể lưu đáp án.'
  }
}

async function submit(): Promise<void> {
  const expected = action()
  if (!expected.attemptId || !expected.sessionId) return
  actionError.value = null
  try {
    await store.submitAssessment(expected.attemptId, expected.sessionId, controller?.signal)
    if (!actionCurrent(expected)) throw new CourseContextInvalidated()
    await store.loadProgress(expected.courseId, controller?.signal)
    if (!actionCurrent(expected)) throw new CourseContextInvalidated()
    ownedSessionId = null
  } catch (cause) {
    if (actionCurrent(expected) && !discarded(cause)) actionError.value = 'Không thể nộp checkpoint.'
  }
}

watch([courseId, checkpointId], () => { if (alive) void load() })
watch(() => auth.authenticatedSessionGeneration, () => {
  generation += 1
  controller?.abort()
  store.clearAssessment()
  if (ownedSessionId) store.abandonCourseSession(ownedSessionId)
  ownedSessionId = null
  if (alive && auth.user && auth.accessToken) void load()
}, { flush: 'post' })
onMounted(() => { void load() })
onBeforeUnmount(() => {
  alive = false
  generation += 1
  controller?.abort()
  store.clearAssessment()
  if (ownedSessionId) store.abandonCourseSession(ownedSessionId)
})
</script>

<template>
  <main class="checkpoint" aria-labelledby="checkpoint-title" :aria-busy="store.loading || undefined">
    <RouterLink class="checkpoint__back" :to="{ name: 'course-overview', params: { courseId } }">← Quay lại lộ trình</RouterLink>
    <h1 id="checkpoint-title">{{ checkpoint?.titleVi ?? 'Checkpoint HSK 1' }}</h1>
    <p v-if="store.loading" role="status">Đang tải checkpoint…</p>
    <section v-else-if="pageError" class="checkpoint__message" role="alert">
      <p>{{ pageError }}</p>
      <HButton type="button" @click="load">Thử tải lại</HButton>
    </section>
    <template v-else-if="checkpoint">
      <p>{{ checkpoint.description }}</p>
      <section aria-labelledby="covered-lessons-title">
        <h2 id="covered-lessons-title">Bài học được kiểm tra</h2>
        <ol class="checkpoint__lessons">
          <li v-for="lesson in coveredLessons" :key="lesson.id">Bài {{ lesson.order }}: {{ lesson.titleVi }}</li>
        </ol>
      </section>
      <p v-if="summary" data-testid="checkpoint-history">
        Gần nhất: {{ summary.latestScore === null ? 'chưa có' : `${summary.latestScore}%` }} ·
        Tốt nhất: {{ summary.bestScore === null ? 'chưa có' : `${summary.bestScore}%` }} ·
        {{ summary.attemptCount }} lượt đã nộp
      </p>
      <LessonAssessmentStep
        :attempt="currentAssessment"
        :result="currentResult"
        :loading="store.loading"
        :error="actionError"
        title="Checkpoint"
        start-label="Bắt đầu hoặc tiếp tục checkpoint"
        @start="startAssessment"
        @answer="answer"
        @submit="submit"
        @audio-error="actionError=$event"
      />
      <section v-if="currentResult" aria-labelledby="weak-lessons-title">
        <h2 id="weak-lessons-title">Bài cần ôn lại</h2>
        <ul v-if="weakLessons.length">
          <li v-for="lesson in weakLessons" :key="lesson.id">
            <RouterLink data-testid="weak-lesson-link" :to="{ name: 'course-lesson', params: { courseId, lessonId: lesson.id } }">Bài {{ lesson.order }}: {{ lesson.titleVi }}</RouterLink>
          </li>
        </ul>
        <p v-else>Bạn đã hoàn thành checkpoint mà không có bài yếu cần ôn lại.</p>
      </section>
    </template>
  </main>
</template>

<style scoped>
.checkpoint { width: min(100%, 62rem); margin: 0 auto; overflow-wrap: anywhere; }
.checkpoint__back { display: inline-block; margin-bottom: 1.5rem; font-weight: 800; }
h1, h2 { font-family: var(--hz-font-heading); }
h1 { margin: 0; font-size: clamp(2.2rem, 7vw, 4.5rem); }
.checkpoint__message, .checkpoint > section, .checkpoint > template { max-width: 100%; }
.checkpoint__message { margin-top: 2rem; border-left: 4px solid var(--hz-olive); border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.25rem; }
.checkpoint__lessons { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .6rem; padding-left: 1.5rem; }
@media (max-width: 700px) {
  .checkpoint__lessons { grid-template-columns: 1fr; }
}
</style>
