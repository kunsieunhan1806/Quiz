<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import { useAuthStore } from '../auth/auth.store'
import { isInteractiveTarget } from '../study/shortcuts'
import { createSpeechAdapter } from '../study/speech'
import { ExamApiError } from './exam.api'
import ExamProgress from './components/ExamProgress.vue'
import ExamTimer from './components/ExamTimer.vue'
import ListeningQuestion from './components/ListeningQuestion.vue'
import ReadingQuestion from './components/ReadingQuestion.vue'
import {
  ExamContextInvalidated,
  ExamInteractionConflict,
  ExamOfflinePending,
  useExamStore,
} from './exam.store'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const exams = useExamStore()
const speech = createSpeechAdapter(window)
const attemptId = computed(() => String(route.params.attemptId ?? ''))
const currentIndex = ref(0)
const loading = ref(true)
const loadError = ref<string | null>(null)
const answering = ref(false)
const answerError = ref<string | null>(null)
const playing = ref(false)
const playError = ref<string | null>(null)
const speechError = ref<string | null>(null)
const timerLocked = ref(false)
const submitting = ref(false)
const submitError = ref<string | null>(null)
const retryAvailable = ref(false)
const reconcilingAnswer = ref(false)
const submitOpen = ref(false)
const content = ref<HTMLElement | null>(null)
type ButtonComponentRef = { $el: HTMLButtonElement }
const confirmButton = ref<ButtonComponentRef | null>(null)
const cancelButton = ref<ButtonComponentRef | null>(null)
const retryFinalizationButton = ref<ButtonComponentRef | null>(null)

let alive = true
let generation = 0
let speechGeneration = 0
let finalizationTask: Promise<void> | null = null
let answerReconciliationTask: Promise<void> | null = null
let submitOpener: HTMLElement | null = null
let leavingForResult = false
let routeLeaving = false
let inertLayout: HTMLElement | null = null
let layoutWasInert = false
let layoutAriaHidden: string | null = null

const attempt = computed(() => exams.activeAttempt)
const currentQuestion = computed(() => attempt.value?.questions[currentIndex.value] ?? null)
const answeredCount = computed(() => attempt.value?.questions.filter((question) => question.selectedOptionId).length ?? 0)
const pageInactive = computed(() => (
  loading.value
  || !currentQuestion.value
  || exams.locked
  || Boolean(exams.answerReconciliation)
  || timerLocked.value
  || Boolean(exams.examResult)
  || submitting.value
))
const questionDisabled = computed(() => pageInactive.value || answering.value || submitOpen.value)
const questionStatus = computed(() => {
  if (answering.value) return 'Đang lưu lựa chọn…'
  if (exams.answerReconciliation?.questionIndex === currentQuestion.value?.index) return 'Cần đồng bộ lại trạng thái lựa chọn'
  if (exams.answerRejection?.questionIndex === currentQuestion.value?.index) return 'Lựa chọn không được lưu'
  if (exams.unsyncedCount > 0) return `${exams.unsyncedCount} câu chưa đồng bộ · sẽ thử lại khi có mạng`
  if (currentQuestion.value?.selectedOptionId) return 'Đã lưu'
  return 'Chưa trả lời'
})

function isCurrent(expectedGeneration: number, expectedAttemptId: string, expectedUserId: string): boolean {
  return alive
    && generation === expectedGeneration
    && attemptId.value === expectedAttemptId
    && auth.user?.id === expectedUserId
    && exams.activeAttempt?.attemptId === expectedAttemptId
}

function cancelSpeech(): void {
  speechGeneration += 1
  speech.cancel()
}

function safeMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message && !cause.message.startsWith('EXAM_')) return cause.message
  return fallback
}

function isTerminalAnswerFailure(cause: unknown): cause is ExamApiError {
  return cause instanceof ExamApiError
    && cause.status >= 400
    && cause.status < 500
    && cause.code !== 'EXAM_ANSWER_STALE'
    && cause.code !== 'EXAM_FINISHED'
}

function isRetryableFinalizationFailure(cause: unknown): cause is ExamApiError {
  return cause instanceof ExamApiError && (cause.status === 0 || cause.status >= 500)
}

function finalizationError(cause: unknown): string {
  if (isRetryableFinalizationFailure(cause)) {
    return 'Chưa thể chốt bài do kết nối hoặc máy chủ tạm thời. Bài đã được khóa an toàn; hãy thử chốt lại.'
  }
  return safeMessage(cause, 'Không thể nộp bài. Vui lòng thử lại với cùng bài luyện.')
}

function navigateToResult(expectedAttemptId: string): void {
  if (!alive || leavingForResult || attemptId.value !== expectedAttemptId) return
  leavingForResult = true
  void router.push({ name: 'exam-result', params: { attemptId: expectedAttemptId } })
}

function finalize(expiring: boolean): Promise<void> {
  if (expiring && submitOpen.value) closeSubmit(false)
  if (finalizationTask) {
    if (expiring) {
      cancelSpeech()
      timerLocked.value = true
      try {
        void exams.expire().catch(() => undefined)
      } catch {
        // The active task owns the visible error state for this finalization.
      }
    }
    return finalizationTask
  }
  const expectedGeneration = generation
  const expectedAttemptId = attemptId.value
  const expectedUserId = auth.user?.id
  if (!expectedUserId || !exams.activeAttempt || exams.examResult) {
    if (exams.examResult) navigateToResult(expectedAttemptId)
    return Promise.resolve()
  }
  cancelSpeech()
  timerLocked.value ||= expiring
  submitting.value = true
  submitError.value = null
  retryAvailable.value = false
  const request = (async () => {
    try {
      await (expiring ? exams.expire() : exams.submit())
      if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) navigateToResult(expectedAttemptId)
    } catch (cause) {
      if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId) || cause instanceof ExamContextInvalidated) return
      submitError.value = cause instanceof ExamOfflinePending
        ? 'Còn câu trả lời chưa đồng bộ. Hãy kết nối mạng rồi thử nộp lại.'
        : finalizationError(cause)
      retryAvailable.value = exams.locked && isRetryableFinalizationFailure(cause)
    } finally {
      if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) {
        submitting.value = false
        if (retryAvailable.value) {
          await nextTick()
          retryFinalizationButton.value?.$el.focus()
        }
      }
    }
  })().finally(() => {
    if (finalizationTask === request) finalizationTask = null
  })
  finalizationTask = request
  return request
}

function retryAnswerReconciliation(): Promise<void> {
  if (answerReconciliationTask) return answerReconciliationTask
  if (!exams.answerReconciliation) return Promise.resolve()
  const expectedGeneration = generation
  const expectedAttemptId = attemptId.value
  const expectedUserId = auth.user?.id
  if (!expectedUserId || !exams.activeAttempt || exams.examResult) return Promise.resolve()
  cancelSpeech()
  reconcilingAnswer.value = true
  const request = exams.retryAnswerReconciliation().catch((cause) => {
    if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId) || cause instanceof ExamContextInvalidated) return
    // The store retains a sanitized, actionable reconciliation message.
  }).finally(() => {
    if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) reconcilingAnswer.value = false
    if (answerReconciliationTask === request) answerReconciliationTask = null
  })
  answerReconciliationTask = request
  return request
}

function retryFinalization(): Promise<void> {
  if (finalizationTask) return finalizationTask
  if (!retryAvailable.value || !exams.locked) return Promise.resolve()
  const expectedGeneration = generation
  const expectedAttemptId = attemptId.value
  const expectedUserId = auth.user?.id
  if (!expectedUserId || !exams.activeAttempt || exams.examResult) return Promise.resolve()
  cancelSpeech()
  submitting.value = true
  submitError.value = null
  retryAvailable.value = false
  const request = (async () => {
    try {
      await exams.retryFinalization()
      if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) navigateToResult(expectedAttemptId)
    } catch (cause) {
      if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId) || cause instanceof ExamContextInvalidated) return
      submitError.value = finalizationError(cause)
      retryAvailable.value = isRetryableFinalizationFailure(cause)
    } finally {
      if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) submitting.value = false
    }
  })().finally(() => {
    if (finalizationTask === request) finalizationTask = null
  })
  finalizationTask = request
  return request
}

async function initialize(): Promise<void> {
  const expectedGeneration = ++generation
  const expectedAttemptId = attemptId.value
  const expectedUserId = auth.user?.id
  cancelSpeech()
  answerReconciliationTask = null
  currentIndex.value = 0
  loading.value = true
  loadError.value = null
  answering.value = false
  answerError.value = null
  playing.value = false
  playError.value = null
  speechError.value = null
  timerLocked.value = false
  submitError.value = null
  retryAvailable.value = false
  reconcilingAnswer.value = false
  submitOpen.value = false
  leavingForResult = false

  if (!expectedUserId || !expectedAttemptId) {
    loadError.value = 'Không tìm thấy bài luyện cần mở.'
    loading.value = false
    return
  }
  try {
    const loaded = exams.activeAttempt?.attemptId === expectedAttemptId
      ? exams.activeAttempt
      : await exams.resume(expectedAttemptId)
    if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) return
    loading.value = false
    if (exams.examResult) navigateToResult(expectedAttemptId)
    else if (loaded.finalizationRequired || loaded.effectiveStatus !== 'IN_PROGRESS') {
      timerLocked.value = true
      void finalize(true)
    }
  } catch (cause) {
    if (!alive || generation !== expectedGeneration || cause instanceof ExamContextInvalidated) return
    loadError.value = safeMessage(cause, 'Không thể tải bài luyện. Vui lòng thử lại.')
  } finally {
    if (alive && generation === expectedGeneration) loading.value = false
  }
}

async function selectOption(optionId: string): Promise<void> {
  const question = currentQuestion.value
  const expectedUserId = auth.user?.id
  if (!question || !expectedUserId || questionDisabled.value) return
  const expectedGeneration = generation
  const expectedAttemptId = attemptId.value
  answering.value = true
  answerError.value = null
  try {
    await exams.saveAnswer(question.index, optionId)
  } catch (cause) {
    if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId) || cause instanceof ExamContextInvalidated) return
    answerError.value = cause instanceof ExamInteractionConflict
      ? 'Bài luyện đã khóa thay đổi đáp án.'
      : isTerminalAnswerFailure(cause)
        ? null
      : 'Chưa thể đồng bộ lựa chọn. Đáp án vẫn được giữ an toàn trên thiết bị này.'
  } finally {
    if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) answering.value = false
  }
}

async function playQuestion(): Promise<void> {
  const question = currentQuestion.value
  const expectedUserId = auth.user?.id
  if (
    !question
    || question.section !== 'LISTENING'
    || !expectedUserId
    || !speech.supported
    || pageInactive.value
    || submitOpen.value
    || playing.value
    || question.playCount >= 2
  ) return
  const expectedGeneration = generation
  const expectedSpeechGeneration = speechGeneration
  const expectedAttemptId = attemptId.value
  const expectedQuestionId = question.id
  const expectedQuestionIndex = question.index
  playing.value = true
  playError.value = null
  speechError.value = null
  try {
    const response = await exams.play(expectedQuestionIndex)
    if (
      !isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)
      || speechGeneration !== expectedSpeechGeneration
      || currentQuestion.value?.id !== expectedQuestionId
      || submitting.value
    ) return
    if (!speech.speak(response.speechText)) {
      speechError.value = 'Không thể phát âm thanh trên thiết bị này. Lượt nghe đã được ghi nhận và không được hoàn lại.'
    }
  } catch (cause) {
    if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId) || cause instanceof ExamContextInvalidated) return
    playError.value = safeMessage(cause, 'Không thể lấy câu nghe. Vui lòng thử lại nếu vẫn còn lượt.')
  } finally {
    if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) playing.value = false
  }
}

function moveQuestion(delta: -1 | 1): void {
  if (loading.value || submitOpen.value || submitting.value || exams.examResult) return
  const nextIndex = currentIndex.value + delta
  if (!attempt.value || nextIndex < 0 || nextIndex >= attempt.value.questions.length) return
  cancelSpeech()
  currentIndex.value = nextIndex
  answerError.value = null
  playError.value = null
  speechError.value = null
}

function inertAppBackground(): void {
  if (inertLayout) return
  const layout = content.value?.closest<HTMLElement>('[data-exam-layout-root]') ?? null
  if (!layout) return
  inertLayout = layout
  layoutWasInert = layout.hasAttribute('inert')
  layoutAriaHidden = layout.getAttribute('aria-hidden')
  layout.setAttribute('inert', '')
  layout.setAttribute('aria-hidden', 'true')
}

function restoreAppBackground(): void {
  if (!inertLayout) return
  if (!layoutWasInert) inertLayout.removeAttribute('inert')
  if (layoutAriaHidden === null) inertLayout.removeAttribute('aria-hidden')
  else inertLayout.setAttribute('aria-hidden', layoutAriaHidden)
  inertLayout = null
  layoutWasInert = false
  layoutAriaHidden = null
}

function openSubmit(): void {
  if (pageInactive.value || submitOpen.value) return
  submitOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  cancelSpeech()
  submitOpen.value = true
  inertAppBackground()
  void nextTick(() => confirmButton.value?.$el.focus())
}

function closeSubmit(restoreFocus = true): void {
  submitOpen.value = false
  restoreAppBackground()
  if (restoreFocus) void nextTick(() => submitOpener?.focus())
}

function confirmSubmit(): void {
  if (!submitOpen.value || submitting.value) return
  closeSubmit(false)
  void finalize(false)
}

function onTimerLock(): void {
  if (submitOpen.value) closeSubmit(false)
  timerLocked.value = true
  cancelSpeech()
}

function onTimerExpired(): void {
  void finalize(true)
}

function onDialogKeydown(event: KeyboardEvent): boolean {
  if (!submitOpen.value) return false
  if (event.key === 'Escape') {
    event.preventDefault()
    closeSubmit()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const next = document.activeElement === confirmButton.value?.$el
      ? cancelButton.value?.$el
      : confirmButton.value?.$el
    next?.focus()
  }
  return true
}

function onShortcut(event: KeyboardEvent): void {
  if (onDialogKeydown(event)) return
  if (
    event.defaultPrevented
    || event.repeat
    || event.isComposing
    || event.altKey
    || event.metaKey
    || event.shiftKey
    || isInteractiveTarget(event.target)
    || pageInactive.value
  ) return
  if (event.ctrlKey) {
    if (event.key === 'Enter') {
      event.preventDefault()
      openSubmit()
    }
    return
  }

  let accepted = true
  if (/^[1-4]$/.test(event.key)) {
    const option = currentQuestion.value?.options[Number(event.key) - 1]
    if (option) void selectOption(option.id)
    else accepted = false
  } else if (event.key.toLowerCase() === 'p') void playQuestion()
  else if (event.key === 'ArrowLeft') moveQuestion(-1)
  else if (event.key === 'ArrowRight') moveQuestion(1)
  else accepted = false
  if (accepted) event.preventDefault()
}

onMounted(() => window.addEventListener('keydown', onShortcut))

onBeforeRouteLeave(() => {
  routeLeaving = true
  cancelSpeech()
  restoreAppBackground()
  if (!leavingForResult) exams.reset()
  return true
})

onBeforeRouteUpdate((to) => {
  if (String(to.params.attemptId ?? '') !== attemptId.value) {
    cancelSpeech()
    restoreAppBackground()
    exams.reset()
  }
  return true
})

watch(attemptId, () => { void initialize() }, { immediate: true })
watch(() => auth.user?.id ?? null, (userId, previousUserId) => {
  if (userId === previousUserId) return
  generation += 1
  cancelSpeech()
  submitOpen.value = false
  restoreAppBackground()
})
watch(() => exams.answerReconciliation, (reconciliation) => {
  if (!reconciliation || !submitOpen.value) return
  closeSubmit(false)
})
watch(() => exams.examResult?.attemptId ?? null, (resultAttemptId) => {
  if (resultAttemptId !== attemptId.value || leavingForResult || !alive) return
  cancelSpeech()
  navigateToResult(resultAttemptId)
})

onBeforeUnmount(() => {
  alive = false
  generation += 1
  cancelSpeech()
  restoreAppBackground()
  window.removeEventListener('keydown', onShortcut)
  if (!routeLeaving && !leavingForResult) exams.reset()
})
</script>

<template>
  <section data-testid="exam-page" class="exam-page" aria-labelledby="exam-title" :aria-busy="loading || undefined">
    <div v-if="loading" class="exam-page__state" role="status">Đang tải bài luyện…</div>
    <div v-else-if="loadError" class="exam-page__state" role="alert">
      <p>{{ loadError }}</p>
      <HButton type="button" @click="initialize">Thử tải lại</HButton>
    </div>

    <template v-else-if="attempt && currentQuestion">
      <div
        ref="content"
        data-testid="exam-content"
        class="exam-page__content"
        :inert="submitOpen || undefined"
        :aria-hidden="submitOpen || undefined"
      >
        <header class="exam-page__header">
          <div>
            <p class="exam-page__eyebrow">Bài luyện mô phỏng · {{ attempt.hskLevel }}</p>
            <h1 id="exam-title">Nghe kỹ, đọc chậm, chọn chắc</h1>
          </div>
          <ExamTimer
            v-if="exams.timeSample"
            :expires-at="attempt.expiresAt"
            :sample="exams.timeSample"
            @lock="onTimerLock"
            @expired="onTimerExpired"
          />
        </header>

        <ExamProgress
          :current="currentIndex + 1"
          :total="attempt.questions.length"
          :answered="answeredCount"
          :section="currentQuestion.section"
        />

        <main class="exam-page__paper">
          <ListeningQuestion
            v-if="currentQuestion.section === 'LISTENING'"
            :question="currentQuestion"
            :selected-option-id="currentQuestion.selectedOptionId"
            :disabled="questionDisabled"
            :playing="playing"
            :speech-supported="speech.supported"
            @select="selectOption"
            @play="playQuestion"
          />
          <ReadingQuestion
            v-else
            :question="currentQuestion"
            :selected-option-id="currentQuestion.selectedOptionId"
            :disabled="questionDisabled"
            @select="selectOption"
          />
        </main>

        <p v-if="currentQuestion.section === 'LISTENING' && !speech.supported" data-testid="speech-unavailable" class="exam-page__notice" role="status">
          Trình duyệt không hỗ trợ phát âm. Bạn vẫn có thể xem lựa chọn, chuyển câu, trả lời phần đọc và nộp bài; chỉ nút phát bị tắt.
        </p>
        <p v-if="speechError" data-testid="speech-error" class="exam-page__alert" role="alert">{{ speechError }}</p>
        <p v-if="playError" class="exam-page__alert" role="alert">{{ playError }}</p>
        <p v-if="answerError && !exams.answerRejection && !exams.answerReconciliation" class="exam-page__alert" role="alert">{{ answerError }}</p>
        <template v-if="exams.answerReconciliation">
          <p data-testid="answer-reconciliation" class="exam-page__alert" role="alert">
            Câu {{ exams.answerReconciliation.questionIndex + 1 }} chưa thể xác nhận. {{ exams.answerReconciliation.message }}
          </p>
          <HButton
            data-testid="retry-answer-reconciliation"
            type="button"
            :disabled="reconcilingAnswer || exams.locked"
            @click="retryAnswerReconciliation"
          >{{ reconcilingAnswer ? 'Đang đồng bộ…' : 'Thử đồng bộ lại' }}</HButton>
        </template>
        <p v-if="exams.answerRejection" data-testid="answer-rejected" class="exam-page__alert" role="alert">
          Máy chủ từ chối lựa chọn ở câu {{ exams.answerRejection.questionIndex + 1 }}. Lựa chọn không được lưu; trạng thái chính xác đã được tải lại.
        </p>
        <p v-if="submitError" data-testid="finalization-error" class="exam-page__alert" role="alert">{{ submitError }}</p>
        <HButton
          v-if="retryAvailable"
          ref="retryFinalizationButton"
          data-testid="retry-finalization"
          type="button"
          :disabled="submitting"
          @click="retryFinalization"
        >{{ submitting ? 'Đang chốt bài…' : 'Thử chốt bài lại' }}</HButton>
        <p v-if="exams.storageError" class="exam-page__alert" role="alert">Dữ liệu đồng bộ trên trình duyệt không an toàn. Bài luyện đã được khóa.</p>

        <div class="exam-page__footer">
          <p data-testid="question-status" class="exam-page__status" aria-live="polite">{{ questionStatus }}</p>
          <div class="exam-page__navigation">
            <HButton
              data-testid="previous-question"
              type="button"
              variant="secondary"
              :disabled="currentIndex === 0 || submitting"
              @click="moveQuestion(-1)"
            >Câu trước</HButton>
            <HButton
              data-testid="next-question"
              type="button"
              variant="secondary"
              :disabled="currentIndex >= attempt.questions.length - 1 || submitting"
              @click="moveQuestion(1)"
            >Câu tiếp theo</HButton>
            <HButton
              data-testid="open-submit"
              type="button"
              :disabled="pageInactive"
              @click="openSubmit"
            >Nộp bài</HButton>
          </div>
          <p class="exam-page__shortcuts">Phím tắt: <kbd>1–4</kbd> chọn · <kbd>P</kbd> nghe · <kbd>← →</kbd> chuyển câu · <kbd>Ctrl+Enter</kbd> nộp</p>
        </div>
      </div>

      <Teleport to="body">
        <div v-if="submitOpen" class="exam-page__modal" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="submit-title" aria-describedby="submit-description">
            <p class="exam-page__eyebrow">Xác nhận</p>
            <h2 id="submit-title">Nộp bài luyện ngay?</h2>
            <p id="submit-description">Bạn đã chọn {{ answeredCount }} / {{ attempt.questions.length }} câu. Sau khi nộp, đáp án không thể thay đổi.</p>
            <div class="exam-page__modal-actions">
              <HButton ref="cancelButton" data-testid="cancel-submit" type="button" variant="secondary" @click="closeSubmit()">Tiếp tục làm</HButton>
              <HButton ref="confirmButton" data-testid="confirm-submit" type="button" @click="confirmSubmit">Nộp bài</HButton>
            </div>
          </section>
        </div>
      </Teleport>
    </template>
  </section>
</template>

<style scoped>
.exam-page { width: min(100%, 68rem); margin: 0 auto; }
.exam-page__content { display: grid; gap: 1rem; }
.exam-page__header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.exam-page__header time { border-radius: 999px; background: var(--hz-surface); padding: .55rem .85rem; font-family: var(--hz-font-heading); font-variant-numeric: tabular-nums; }
.exam-page__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .75rem; font-weight: 800; letter-spacing: .09em; text-transform: uppercase; }
h1, h2 { margin: 0; font-family: var(--hz-font-heading); }
h1 { font-size: clamp(1.65rem, 4.5vw, 2.8rem); }
.exam-page__paper { border-radius: var(--hz-radius-lg); background: var(--hz-surface); padding: clamp(1.2rem, 4vw, 2.2rem); box-shadow: var(--hz-shadow-lg); }
.exam-page__footer { display: grid; gap: .75rem; }
.exam-page__status { margin: 0; color: var(--hz-olive-dark); font-size: .85rem; font-weight: 800; text-align: center; }
.exam-page__navigation { display: flex; flex-wrap: wrap; justify-content: center; gap: .65rem; }
.exam-page__shortcuts { margin: 0; color: rgb(32 30 29 / 58%); font-size: .76rem; text-align: center; }
kbd { border: 1px solid rgb(32 30 29 / 18%); border-radius: .3rem; background: var(--hz-surface); padding: .08rem .3rem; }
.exam-page__notice, .exam-page__alert { margin: 0; border-left: 4px solid var(--hz-clay); border-radius: var(--hz-radius-sm); background: #fff2eb; padding: .75rem 1rem; }
.exam-page__state { max-width: 40rem; margin: 4rem auto; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
.exam-page__modal { position: fixed; z-index: 50; inset: 0; display: grid; place-items: center; background: rgb(32 30 29 / 48%); padding: 1rem; }
.exam-page__modal section { width: min(100%, 32rem); border-radius: var(--hz-radius-lg); background: var(--hz-paper); padding: 1.6rem; box-shadow: var(--hz-shadow-lg); }
.exam-page__modal section > p:not(.exam-page__eyebrow) { line-height: 1.5; }
.exam-page__modal-actions { display: flex; justify-content: flex-end; gap: .65rem; margin-top: 1.25rem; }
@media (max-width: 650px) { .exam-page__header { align-items: center; } .exam-page__header h1 { font-size: 1.45rem; } .exam-page__shortcuts { display: none; } }
</style>
