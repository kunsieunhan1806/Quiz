<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import type { CourseLessonStep } from '@hanzi/shared'
import HButton from '../../components/ui/HButton.vue'
import { CourseContextInvalidated, useCourseStore } from './course.store'
import { CourseApiError } from './course.api'
import { useAuthStore } from '../auth/auth.store'
import LessonStepNav from './components/LessonStepNav.vue'
import OverviewStep from './components/OverviewStep.vue'
import VocabularyStep from './components/VocabularyStep.vue'
import DialogueStep from './components/DialogueStep.vue'
import GrammarStep from './components/GrammarStep.vue'
import PronunciationWritingStep from './components/PronunciationWritingStep.vue'
import LessonAssessmentStep from './components/LessonAssessmentStep.vue'

const route = useRoute()
const router = useRouter()
const store = useCourseStore()
const auth = useAuthStore()
const pageError = ref<string | null>(null)
let alive = true
let controller: AbortController | null = null
let ownedSessionId: string | null = null
const courseId = computed(() => String(route.params.courseId))
const lessonId = computed(() => String(route.params.lessonId))
const activeStepId = ref('')
const actionError = ref<string | null>(null)
const workspaceKey = ref(0)
const activeStep = computed<CourseLessonStep | null>(() => store.lesson?.lesson.steps.find((step) => step.id === activeStepId.value) ?? store.lesson?.lesson.steps[0] ?? null)
const vocabularyStep = computed(() => activeStep.value?.type === 'VOCABULARY' ? activeStep.value : null)
const currentRevision = computed(() => store.progress?.lessons.find((item) => item.lessonId === lessonId.value)?.revision ?? 0)
const currentAssessment = computed(() => store.assessment?.lessonId === lessonId.value ? store.assessment : null)
const currentAssessmentResult = computed(() => currentAssessment.value ? store.assessmentResult : null)
const workspaceIdentity = computed(() => `${auth.user?.id ?? 'anonymous'}:${courseId.value}:${lessonId.value}:${activeStep.value?.id ?? ''}:${workspaceKey.value}`)

type ActionIdentity = { userId: string | null; courseId: string; lessonId: string; sessionId: string | null }
function actionIdentity(): ActionIdentity { return { userId: auth.user?.id ?? null, courseId: courseId.value, lessonId: lessonId.value, sessionId: ownedSessionId } }
function isActionCurrent(expected: ActionIdentity, attemptId?: string): boolean {
  return alive
    && auth.user?.id === expected.userId
    && courseId.value === expected.courseId
    && lessonId.value === expected.lessonId
    && ownedSessionId === expected.sessionId
    && (attemptId === undefined || currentAssessment.value?.attemptId === attemptId)
}
function isDiscardedAction(cause: unknown): boolean {
  return cause instanceof CourseContextInvalidated || (cause instanceof Error && cause.name === 'AbortError')
}

async function load(): Promise<void> {
  if (ownedSessionId) { store.abandonCourseSession(ownedSessionId); ownedSessionId = null }
  controller?.abort()
  const request = new AbortController()
  controller = request
  pageError.value = null
  actionError.value = null
  try {
    await store.loadLesson(courseId.value, lessonId.value, request.signal)
    try { await store.loadProgress(courseId.value, request.signal) } catch (cause) { if (cause instanceof CourseApiError && cause.code === 'COURSE_ENROLLMENT_NOT_FOUND') await store.enroll(courseId.value, request.signal); else throw cause }
    const stepIds = new Set(store.lesson?.lesson.steps.map((step) => step.id) ?? [])
    const lessonProgress = store.progress?.lessons.find((item) => item.lessonId === lessonId.value)
    const resumed = lessonProgress?.currentStepId ?? (store.progress?.enrollment.currentLessonId === lessonId.value ? store.progress.enrollment.currentStepId : null)
    activeStepId.value = resumed && stepIds.has(resumed) ? resumed : (store.lesson?.lesson.steps[0]?.id ?? '')
    ownedSessionId = (await store.startCourseSession(request.signal)).id
  } catch (cause) {
    if (alive && !request.signal.aborted && !(cause instanceof CourseContextInvalidated)) pageError.value = 'Không thể tải bài học. Vui lòng thử lại.'
  }
}
async function save(completed: boolean, leave = false): Promise<void> {
  const step = activeStep.value; const expected = actionIdentity(); const expectedRevision = currentRevision.value
  if (!step || (leave && !expected.sessionId)) return
  actionError.value = null
  try {
    await store.saveStep(expected.courseId, expected.lessonId, step.id, { expectedRevision, completed, state: {} }, controller?.signal)
    if (!isActionCurrent(expected)) throw new CourseContextInvalidated()
    if (leave && expected.sessionId) {
      await store.completeCourseSession(expected.sessionId, controller?.signal)
      if (!isActionCurrent(expected)) throw new CourseContextInvalidated()
      ownedSessionId = null
      await router.push({ name: 'course-overview', params: { courseId: expected.courseId } })
    }
  } catch (cause) {
    if (isActionCurrent(expected) && !isDiscardedAction(cause)) actionError.value = 'Không thể lưu tiến độ. Vui lòng thử lại.'
  }
}
async function startAssessment(): Promise<void> {
  const expected = actionIdentity()
  actionError.value = null
  try {
    const started = await store.startAssessment(expected.courseId, expected.lessonId, controller?.signal)
    if (!isActionCurrent(expected, started.attemptId)) throw new CourseContextInvalidated()
  } catch (cause) {
    if (isActionCurrent(expected) && !isDiscardedAction(cause)) actionError.value = 'Không thể bắt đầu kiểm tra.'
  }
}
async function answer(index:number, optionId:string): Promise<void> {
  const attemptId = currentAssessment.value?.attemptId; const expected = actionIdentity()
  if (!attemptId) return
  actionError.value = null
  try {
    await store.saveAssessmentAnswer(attemptId,index,{expectedRevision:currentAssessment.value?.revision ?? 0,selectedOptionId:optionId},controller?.signal)
  } catch (cause) {
    if (isActionCurrent(expected, attemptId) && !isDiscardedAction(cause)) actionError.value='Không thể lưu đáp án.'
  }
}
async function submit(): Promise<void> {
  const attemptId = currentAssessment.value?.attemptId; const expected = actionIdentity()
  if (!attemptId || !expected.sessionId) return
  actionError.value = null
  try {
    await store.submitAssessment(attemptId, expected.sessionId, controller?.signal)
    if (!isActionCurrent(expected, attemptId)) throw new CourseContextInvalidated()
    await store.loadProgress(expected.courseId, controller?.signal)
    ownedSessionId = null
  } catch (cause) {
    if (isActionCurrent(expected, attemptId) && !isDiscardedAction(cause)) actionError.value = 'Không thể nộp bài.'
  }
}
watch([courseId, lessonId], () => { if (alive) void load() })
watch(() => auth.authenticatedSessionGeneration, () => {
  workspaceKey.value += 1
  controller?.abort()
  if (ownedSessionId) { store.abandonCourseSession(ownedSessionId); ownedSessionId = null }
  if (alive && auth.user && auth.accessToken) void load()
}, { flush: 'post' })
onMounted(() => { void load() })
onBeforeUnmount(() => { alive = false; controller?.abort(); if (ownedSessionId) store.abandonCourseSession(ownedSessionId) })
</script>

<template>
  <main class="lesson" aria-labelledby="lesson-title" :aria-busy="store.loading || undefined">
    <h1 id="lesson-title">{{ store.lesson?.lesson.titleVi ?? 'Bài học HSK 1' }}</h1>
    <RouterLink class="lesson__back" :to="{ name: 'course-overview', params: { courseId } }">← Quay lại lộ trình</RouterLink>
    <p v-if="store.loading" class="lesson__status" role="status">Đang tải bài học…</p>
    <section v-else-if="pageError" class="lesson__message" role="alert">
      <p>{{ pageError }}</p><HButton type="button" @click="load">Thử tải lại</HButton>
    </section>
    <template v-else-if="store.lesson">
      <header class="lesson__header">
        <p class="lesson__eyebrow">Bài {{ store.lesson.lesson.order }}</p>
        <p>{{ store.lesson.lesson.description }}</p>
      </header>
      <section class="lesson__shell" aria-label="Các bước của bài học">
        <LessonStepNav :steps="store.lesson.lesson.steps" :active-id="activeStep?.id ?? ''" @select="activeStepId=$event" />
        <ol class="sr-only"><li v-for="step in store.lesson.lesson.steps" :key="step.id" data-testid="lesson-step-label">{{ step.title }}</li></ol>
        <p v-if="actionError" role="alert">{{ actionError }}</p>
        <p v-if="store.syncStatus === 'PENDING'" role="status">Đang chờ đồng bộ</p>
        <p v-else-if="store.syncStatus === 'SAVED'" role="status">Đã lưu tiến độ</p>
        <OverviewStep v-if="activeStep?.type==='OVERVIEW'" :key="workspaceIdentity" :step="activeStep" @complete="save(true)" @audio-error="actionError=$event" />
        <VocabularyStep v-else-if="vocabularyStep" :key="workspaceIdentity" :step="vocabularyStep" :cards="store.lesson.lesson.deck.cards.filter(card=>vocabularyStep!.cardIds.includes(card.id))" :deck-id="store.lesson.lesson.deck.id" @complete="save(true)" @audio-error="actionError=$event" />
        <DialogueStep v-else-if="activeStep?.type==='DIALOGUE'" :key="workspaceIdentity" :step="activeStep" @complete="save(true)" @audio-error="actionError=$event" />
        <GrammarStep v-else-if="activeStep?.type==='GRAMMAR'" :key="workspaceIdentity" :step="activeStep" @complete="save(true)" @audio-error="actionError=$event" />
        <PronunciationWritingStep v-else-if="activeStep?.type==='PRONUNCIATION_WRITING'" :key="workspaceIdentity" :step="activeStep" :deck-id="store.lesson.lesson.deck.id" @complete="save(true)" @audio-error="actionError=$event" />
        <LessonAssessmentStep v-else-if="activeStep?.type==='ASSESSMENT'" :attempt="currentAssessment" :result="currentAssessmentResult" :loading="store.loading" :error="actionError" @start="startAssessment" @answer="answer" @submit="submit" @audio-error="actionError=$event" />
        <div class="lesson__footer"><HButton type="button" data-testid="save-and-exit" @click="save(false,true)">Lưu và thoát</HButton></div>
      </section>
    </template>
  </main>
</template>

<style scoped>
.lesson { width: min(100%, 54rem); margin: 0 auto; }
.lesson__back { display: inline-block; margin-bottom: 1.5rem; font-weight: 800; }
.lesson__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1, h2 { margin: 0; font-family: var(--hz-font-heading); }
h1 { font-size: clamp(2.3rem, 7vw, 4.7rem); }
.lesson__header > p:last-child { color: var(--hz-olive-dark); line-height: 1.6; }
.lesson__shell, .lesson__status, .lesson__message { margin-top: 2rem; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: clamp(1.25rem, 4vw, 2rem); }
.lesson__shell ol { display: grid; gap: .65rem; margin: 1.25rem 0 0; padding-left: 1.5rem; }
.lesson__shell li { padding: .65rem; border-radius: var(--hz-radius-sm); background: var(--hz-paper); font-weight: 700; }
.lesson__message { border-left: 4px solid var(--hz-olive); }
</style>
