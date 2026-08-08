<script setup lang="ts">
import type { QuizAnswerResult, StudySessionDto } from '@hanzi/shared'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HProgress from '../../components/ui/HProgress.vue'
import { StudyContextInvalidated, useStudyStore } from './study.store'
import QuizQuestion from './components/QuizQuestion.vue'
import SessionSummary from './components/SessionSummary.vue'

type QuizQuestionExposed = { focusPrompt(): void }

const route = useRoute()
const study = useStudyStore()
const questionView = ref<QuizQuestionExposed | null>(null)
const deckId = computed(() => String(route.params.deckId ?? ''))
const sessionId = ref<string | null>(null)
const questionIndex = ref(0)
const selectedOptionId = ref<string | null>(null)
const answerResult = ref<QuizAnswerResult | null>(null)
const loading = ref(true)
const issuing = ref(false)
const answering = ref(false)
const finishing = ref(false)
const loadError = ref<string | null>(null)
const issuanceError = ref<string | null>(null)
const answerError = ref<string | null>(null)
const completionError = ref<string | null>(null)
const summary = ref<StudySessionDto | null>(null)

let alive = true
let teardownRequested = false
let generation = 0
let controller: AbortController | null = null
let startingSession: Promise<StudySessionDto> | null = null
let issuanceTask: Promise<void> | null = null
let answerTask: Promise<void> | null = null

const questions = computed(() => study.quizQuestions)
const currentQuestion = computed(() => questions.value[questionIndex.value] ?? null)
const isFinalQuestion = computed(() => questionIndex.value >= questions.value.length - 1)
const pageBusy = computed(() => loading.value || issuing.value || answering.value || finishing.value)

function isGenerationCurrent(expectedGeneration: number, expectedDeckId: string): boolean {
  return alive && !teardownRequested && generation === expectedGeneration && deckId.value === expectedDeckId
}

function isSessionCurrent(expectedGeneration: number, expectedDeckId: string, expectedSessionId: string): boolean {
  return isGenerationCurrent(expectedGeneration, expectedDeckId)
    && sessionId.value === expectedSessionId
    && study.activeSession?.id === expectedSessionId
}

function message(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message && cause.message !== 'STUDY_CONTEXT_INVALIDATED') return cause.message
  return fallback
}

function resetQuestion(): void {
  selectedOptionId.value = null
  answerResult.value = null
  answerError.value = null
  completionError.value = null
}

async function finishSession(
  expectedGeneration: number,
  expectedDeckId: string,
  expectedSessionId: string,
): Promise<void> {
  if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId) || summary.value) return
  finishing.value = true
  completionError.value = null
  try {
    const result = await study.completeSession(controller?.signal)
    if (!isGenerationCurrent(expectedGeneration, expectedDeckId)) return
    summary.value = result
  } catch (cause) {
    if (
      !isGenerationCurrent(expectedGeneration, expectedDeckId)
      || cause instanceof StudyContextInvalidated
      || controller?.signal.aborted
    ) return
    completionError.value = message(cause, 'Đã lưu đáp án nhưng chưa thể kết thúc phiên quiz.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) finishing.value = false
  }
}

async function issueQuestions(
  expectedGeneration: number,
  expectedDeckId: string,
  expectedSessionId: string,
): Promise<void> {
  if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId) || issuing.value) return
  issuing.value = true
  issuanceError.value = null
  const task = (async () => {
    let focusIssuedQuestion = false
    try {
      const response = await study.startQuiz({
        deckId: expectedDeckId,
        sessionId: expectedSessionId,
        questionCount: 10,
      }, controller?.signal)
      if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)) return
      if (response.questions.length === 0) {
        await finishSession(expectedGeneration, expectedDeckId, expectedSessionId)
      } else {
        focusIssuedQuestion = true
      }
    } catch (cause) {
      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || cause instanceof StudyContextInvalidated
        || controller?.signal.aborted
      ) return
      issuanceError.value = `Không thể tải câu hỏi. ${message(cause, 'Vui lòng thử lại với cùng phiên quiz.')}`
    } finally {
      if (isGenerationCurrent(expectedGeneration, expectedDeckId)) issuing.value = false
    }
    if (focusIssuedQuestion && isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)) {
      await nextTick()
      if (isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)) questionView.value?.focusPrompt()
    }
  })()
  issuanceTask = task
  await task
  if (issuanceTask === task) issuanceTask = null
}

async function initialize(): Promise<void> {
  const expectedGeneration = ++generation
  const expectedDeckId = deckId.value
  controller?.abort(new DOMException('Quiz route changed', 'AbortError'))
  controller = new AbortController()
  sessionId.value = null
  questionIndex.value = 0
  loading.value = true
  issuing.value = false
  answering.value = false
  finishing.value = false
  loadError.value = null
  issuanceError.value = null
  summary.value = null
  resetQuestion()

  try {
    const startRequest = study.startSession(
      { mode: 'QUIZ', deckId: expectedDeckId },
      undefined,
      () => isGenerationCurrent(expectedGeneration, expectedDeckId),
    )
    startingSession = startRequest
    let started: StudySessionDto
    try {
      started = await startRequest
    } finally {
      if (startingSession === startRequest) startingSession = null
    }
    if (!isGenerationCurrent(expectedGeneration, expectedDeckId)) return
    sessionId.value = started.id
    loading.value = false
    await issueQuestions(expectedGeneration, expectedDeckId, started.id)
  } catch (cause) {
    if (
      !isGenerationCurrent(expectedGeneration, expectedDeckId)
      || cause instanceof StudyContextInvalidated
      || controller.signal.aborted
    ) return
    loadError.value = message(cause, 'Không thể bắt đầu phiên quiz. Vui lòng thử lại.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) loading.value = false
  }
}

function retryIssuance(): void {
  const activeSessionId = sessionId.value
  if (activeSessionId) void issueQuestions(generation, deckId.value, activeSessionId)
}

async function submitAnswer(optionId: string): Promise<void> {
  const question = currentQuestion.value
  const activeSessionId = sessionId.value
  if (!question || !activeSessionId || answering.value || answerResult.value || summary.value) return
  if (selectedOptionId.value && selectedOptionId.value !== optionId) return
  if (!selectedOptionId.value) selectedOptionId.value = optionId

  const expectedGeneration = generation
  const expectedDeckId = deckId.value
  const expectedSessionId = activeSessionId
  const expectedQuestionId = question.questionId
  const expectedIndex = questionIndex.value
  answering.value = true
  answerError.value = null

  const task = (async () => {
    try {
      const result = await study.answerQuiz({
        sessionId: expectedSessionId,
        questionToken: question.questionToken,
        selectedOptionId: optionId,
      }, controller?.signal)
      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || questionIndex.value !== expectedIndex
        || currentQuestion.value?.questionId !== expectedQuestionId
      ) return
      answerResult.value = result
      if (expectedIndex >= questions.value.length - 1) {
        await finishSession(expectedGeneration, expectedDeckId, expectedSessionId)
      }
    } catch (cause) {
      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || cause instanceof StudyContextInvalidated
        || controller?.signal.aborted
      ) return
      answerError.value = message(cause, 'Không thể gửi đáp án. Lựa chọn được giữ nguyên để thử lại an toàn.')
    } finally {
      if (isGenerationCurrent(expectedGeneration, expectedDeckId)) answering.value = false
    }
  })()
  answerTask = task
  await task
  if (answerTask === task) answerTask = null
}

function selectOption(optionId: string): void {
  void submitAnswer(optionId)
}

function retryAnswer(): void {
  if (selectedOptionId.value && !answerResult.value) void submitAnswer(selectedOptionId.value)
}

function nextQuestion(): void {
  if (!answerResult.value || isFinalQuestion.value || answering.value || finishing.value) return
  questionIndex.value += 1
  resetQuestion()
  void nextTick(() => questionView.value?.focusPrompt())
}

function retryCompletion(): void {
  const activeSessionId = sessionId.value
  if (activeSessionId) void finishSession(generation, deckId.value, activeSessionId)
}

function onBeforeUnload(): void {
  teardownRequested = true
  study.completeSessionOnUnload()
}

async function closeForNavigation(): Promise<void> {
  const startRequest = startingSession
  if (startRequest) await startRequest.catch(() => undefined)
  const expectedSessionId = sessionId.value
  if (!expectedSessionId || study.activeSession?.id !== expectedSessionId) return
  if (issuanceTask) {
    controller?.abort(new DOMException('Quiz navigation', 'AbortError'))
    await issuanceTask.catch(() => undefined)
  }
  if (answerTask) await answerTask.catch(() => undefined)
  if (study.activeSession?.id !== expectedSessionId || study.activeSession.endedAt) return
  try { await study.completeSession() } catch { /* Unmount sends the one-shot keepalive fallback. */ }
}

onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))

onBeforeRouteLeave(async () => {
  await closeForNavigation()
  return true
})

onBeforeRouteUpdate(async (to) => {
  if (String(to.params.deckId ?? '') !== deckId.value) await closeForNavigation()
  return true
})

watch(deckId, () => { void initialize() }, { immediate: true })

onBeforeUnmount(() => {
  teardownRequested = true
  alive = false
  generation += 1
  study.completeSessionOnUnload()
  controller?.abort(new DOMException('Quiz page unmounted', 'AbortError'))
  window.removeEventListener('beforeunload', onBeforeUnload)
})
</script>

<template>
  <section data-testid="quiz-page" class="quiz-page" aria-labelledby="quiz-title" :aria-busy="pageBusy || undefined">
    <template v-if="summary">
      <div
        v-if="answerResult"
        data-testid="quiz-final-feedback"
        class="quiz-page__final-feedback"
        role="status"
        aria-live="polite"
      >
        {{ answerResult.isCorrect ? 'Chính xác!' : 'Chưa đúng.' }} {{ answerResult.explanation }}
      </div>
      <SessionSummary :completed-items="summary.completedItems" :duration-seconds="summary.durationSeconds" mode="quiz" />
    </template>

    <div v-else-if="loading" data-testid="quiz-loading" class="quiz-page__state" role="status">Đang mở phiên quiz…</div>

    <div v-else-if="loadError" class="quiz-page__state" role="alert">
      <p>{{ loadError }}</p>
      <HButton type="button" @click="initialize">Thử bắt đầu lại</HButton>
    </div>

    <div v-else-if="issuanceError" data-testid="quiz-issuance-error" class="quiz-page__state" role="alert">
      <p>{{ issuanceError }}</p>
      <HButton data-testid="retry-issuance" type="button" :disabled="issuing" @click="retryIssuance">Thử tải câu hỏi lại</HButton>
    </div>

    <div v-else-if="issuing" class="quiz-page__state" role="status">Đang chuẩn bị tối đa 10 câu hỏi…</div>

    <div v-else-if="completionError && !currentQuestion" class="quiz-page__state" role="alert">
      <p>{{ completionError }}</p>
      <HButton data-testid="retry-completion" type="button" :disabled="finishing" @click="retryCompletion">Thử kết thúc phiên lại</HButton>
    </div>

    <template v-else-if="currentQuestion">
      <header class="quiz-page__header">
        <p class="quiz-page__eyebrow">Quiz theo bộ thẻ</p>
        <h1 id="quiz-title">Chọn đáp án, nhận phản hồi ngay</h1>
      </header>

      <div class="quiz-page__progress">
        <span>Câu {{ questionIndex + 1 }} / {{ questions.length }}</span>
        <HProgress aria-label="Tiến độ quiz" :value="study.completedItems" :max="Math.max(questions.length, 1)">
          {{ study.completedItems }} trên {{ questions.length }} câu đã lưu
        </HProgress>
      </div>

      <QuizQuestion
        ref="questionView"
        :question="currentQuestion"
        :selected-option-id="selectedOptionId"
        :result="answerResult"
        :pending="answering"
        @select="selectOption"
      />

      <div class="quiz-page__actions">
        <HButton
          v-if="answerError && selectedOptionId && !answerResult"
          data-testid="retry-answer"
          type="button"
          :disabled="answering"
          @click="retryAnswer"
        >Thử gửi lại đáp án</HButton>
        <HButton
          v-else-if="answerResult && !isFinalQuestion"
          data-testid="next-question"
          type="button"
          @click="nextQuestion"
        >Câu tiếp theo</HButton>
        <HButton
          v-if="completionError && answerResult && isFinalQuestion"
          data-testid="retry-completion"
          type="button"
          :disabled="finishing"
          @click="retryCompletion"
        >Thử kết thúc phiên lại</HButton>
        <span v-else-if="answerResult && isFinalQuestion && finishing" role="status">Đang lưu tổng kết…</span>
      </div>
      <p v-if="answerError" class="quiz-page__alert" role="alert">{{ answerError }}</p>
      <p v-if="completionError" class="quiz-page__alert" role="alert">{{ completionError }}</p>
    </template>
  </section>
</template>

<style scoped>
.quiz-page { width: min(100%, 58rem); margin: 0 auto; }
.quiz-page__header { margin: 1rem 0 1.25rem; text-align: center; }
.quiz-page__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1 { margin: 0; font-family: var(--hz-font-heading); font-size: clamp(1.8rem, 5vw, 2.8rem); line-height: 1.08; }
.quiz-page__progress { display: grid; grid-template-columns: auto minmax(8rem, 1fr); align-items: center; gap: 1rem; margin-bottom: 1rem; font-weight: 700; }
.quiz-page__actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .7rem; margin-top: 1rem; }
.quiz-page__state { max-width: 40rem; margin: 4rem auto; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
.quiz-page__alert { border-left: 4px solid #a84c3c; border-radius: var(--hz-radius-sm); background: #fff1eb; padding: .8rem 1rem; }
.quiz-page__final-feedback { max-width: 42rem; margin: 1rem auto -1rem; border-left: 4px solid var(--hz-olive); border-radius: var(--hz-radius-sm); background: rgb(122 138 94 / 15%); padding: .8rem 1rem; }
@media (max-width: 620px) { .quiz-page__progress { grid-template-columns: 1fr; gap: .45rem; } }
</style>
