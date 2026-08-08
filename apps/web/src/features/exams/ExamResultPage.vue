<script setup lang="ts">
import type { ExamResultQuestion } from '@hanzi/shared'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import { useAuthStore } from '../auth/auth.store'
import { ExamContextInvalidated, useExamStore } from './exam.store'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const exams = useExamStore()
const attemptId = computed(() => String(route.params.attemptId ?? ''))
const loading = ref(true)
const loadError = ref<string | null>(null)
let alive = true
let generation = 0
let leavingForExam = false
let routeLeaving = false

const result = computed(() => exams.examResult)
const statusLabel = computed(() => result.value?.status === 'EXPIRED' ? 'Hết giờ' : 'Đã nộp')
const elapsed = computed(() => {
  const startedAt = exams.activeAttempt?.startedAt
  const finalizedAt = result.value?.finalizedAt
  if (!startedAt || !finalizedAt) return 'Không có dữ liệu'
  const seconds = Math.max(0, Math.floor((Date.parse(finalizedAt) - Date.parse(startedAt)) / 1_000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes} phút ${String(seconds % 60).padStart(2, '0')} giây`
})
const finalizedAtCopy = computed(() => {
  const value = result.value?.finalizedAt
  if (!value) return ''
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: auth.user?.timezone || 'UTC',
    }).format(new Date(value))
  } catch {
    return value
  }
})

function selectedAnswer(question: ExamResultQuestion): string {
  return question.options.find((option) => option.id === question.selectedOptionId)?.text ?? 'Chưa chọn'
}

function correctAnswer(question: ExamResultQuestion): string {
  return question.options.find((option) => option.id === question.correctOptionId)?.text ?? 'Không có dữ liệu'
}

function safeMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message && cause.message !== 'EXAM_CONTEXT_INVALIDATED') return cause.message
  return 'Không thể tải kết quả. Vui lòng thử lại.'
}

function isCurrent(expectedGeneration: number, expectedAttemptId: string, expectedUserId: string): boolean {
  return alive
    && generation === expectedGeneration
    && attemptId.value === expectedAttemptId
    && auth.user?.id === expectedUserId
}

async function load(): Promise<void> {
  const expectedGeneration = ++generation
  const expectedAttemptId = attemptId.value
  const expectedUserId = auth.user?.id
  loading.value = true
  loadError.value = null
  leavingForExam = false
  if (!expectedUserId || !expectedAttemptId) {
    loadError.value = 'Không tìm thấy bài luyện cần xem kết quả.'
    loading.value = false
    return
  }
  if (exams.examResult?.attemptId === expectedAttemptId) {
    loading.value = false
    return
  }
  try {
    const loadedAttempt = exams.activeAttempt?.attemptId === expectedAttemptId
      ? exams.activeAttempt
      : await exams.resume(expectedAttemptId)
    if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) return
    if (loadedAttempt.effectiveStatus === 'IN_PROGRESS' || loadedAttempt.finalizationRequired) {
      leavingForExam = true
      await router.replace({ name: 'exam', params: { attemptId: expectedAttemptId } })
      return
    }
    await exams.loadResult()
  } catch (cause) {
    if (!isCurrent(expectedGeneration, expectedAttemptId, expectedUserId) || cause instanceof ExamContextInvalidated) return
    loadError.value = safeMessage(cause)
  } finally {
    if (isCurrent(expectedGeneration, expectedAttemptId, expectedUserId)) loading.value = false
  }
}

function startAnother(): void {
  exams.reset()
  void router.push({ name: 'exam-setup' })
}

onBeforeRouteLeave(() => {
  routeLeaving = true
  if (!leavingForExam) exams.reset()
  return true
})

onBeforeRouteUpdate((to) => {
  if (String(to.params.attemptId ?? '') !== attemptId.value) exams.reset()
  return true
})

watch(attemptId, () => { void load() }, { immediate: true })
watch(() => auth.user?.id ?? null, (userId, previousUserId) => {
  if (userId !== previousUserId) generation += 1
})

onBeforeUnmount(() => {
  alive = false
  generation += 1
  if (!routeLeaving && !leavingForExam) exams.reset()
})
</script>

<template>
  <section data-testid="exam-result-page" class="exam-result" aria-labelledby="exam-result-title">
    <div v-if="loading" class="exam-result__state" role="status">Đang tải kết quả…</div>
    <div v-else-if="loadError" class="exam-result__state" role="alert">
      <p>{{ loadError }}</p>
      <HButton data-testid="retry-result" type="button" @click="load">Thử tải lại</HButton>
    </div>

    <template v-else-if="result">
      <header class="exam-result__header">
        <p class="exam-result__eyebrow">Bài luyện mô phỏng · {{ statusLabel }}</p>
        <h1 id="exam-result-title">Kết quả bài luyện HSK 1</h1>
        <p class="exam-result__disclaimer">Không phải đề thi HSK chính thức</p>
      </header>

      <section class="exam-result__scores" aria-label="Điểm bài luyện">
        <article>
          <span>Tổng điểm</span>
          <strong data-testid="result-total-score">{{ result.totalScore }}%</strong>
        </article>
        <article>
          <span>Nghe</span>
          <strong data-testid="result-listening-score">{{ result.listeningScore }}%</strong>
        </article>
        <article>
          <span>Đọc</span>
          <strong data-testid="result-reading-score">{{ result.readingScore }}%</strong>
        </article>
      </section>

      <div class="exam-result__timing">
        <p>Thời gian làm: <strong data-testid="result-elapsed">{{ elapsed }}</strong></p>
        <p>Hoàn tất lúc: <time data-testid="result-finalized-at" :datetime="result.finalizedAt">{{ finalizedAtCopy }}</time></p>
      </div>

      <p v-if="exams.resultUnsyncedCount > 0" data-testid="result-unsynced" class="exam-result__warning" role="status">
        {{ exams.resultUnsyncedCount }} câu trả lời trên thiết bị chưa kịp đồng bộ trước khi bài được chốt. Điểm phía trên là kết quả chính xác từ máy chủ.
      </p>

      <section id="answers" class="exam-result__answers" aria-labelledby="answers-title">
        <div class="exam-result__answers-heading">
          <div>
            <p class="exam-result__eyebrow">Xem lại</p>
            <h2 id="answers-title">Đáp án và giải thích</h2>
          </div>
          <HButton type="button" @click="startAnother">Làm bài khác</HButton>
        </div>

        <article
          v-for="question in result.questions"
          :key="question.id"
          :data-testid="`result-question-${question.index}`"
          class="exam-result__question"
        >
          <div class="exam-result__question-heading">
            <span>Câu {{ question.index + 1 }} · {{ question.section === 'LISTENING' ? 'Nghe' : 'Đọc' }}</span>
            <strong :class="question.isCorrect ? 'is-correct' : 'is-incorrect'">{{ question.isCorrect ? 'Đúng' : 'Chưa đúng' }}</strong>
          </div>
          <h3>{{ question.promptVi }}</h3>
          <dl>
            <div>
              <dt>Bạn chọn</dt>
              <dd data-testid="selected-answer">{{ selectedAnswer(question) }}</dd>
            </div>
            <div>
              <dt>Đáp án đúng</dt>
              <dd data-testid="correct-answer">{{ correctAnswer(question) }}</dd>
            </div>
          </dl>
          <p class="exam-result__explanation">{{ question.explanation }}</p>
        </article>
      </section>
    </template>
  </section>
</template>

<style scoped>
.exam-result { width: min(100%, 68rem); margin: 0 auto; }
.exam-result__header { max-width: 48rem; margin: 1rem auto 1.75rem; text-align: center; }
.exam-result__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .09em; text-transform: uppercase; }
h1, h2, h3 { margin: 0; font-family: var(--hz-font-heading); }
h1 { font-size: clamp(2rem, 5vw, 3.5rem); }
.exam-result__disclaimer { display: inline-flex; margin: .8rem 0 0; border-radius: 999px; background: rgb(122 138 94 / 16%); color: var(--hz-olive-dark); padding: .45rem .85rem; font-size: .78rem; font-weight: 800; }
.exam-result__scores { display: grid; grid-template-columns: repeat(3, 1fr); gap: .8rem; }
.exam-result__scores article { display: grid; gap: .4rem; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.2rem; text-align: center; }
.exam-result__scores span { color: var(--hz-olive-dark); font-weight: 700; }
.exam-result__scores strong { font-family: var(--hz-font-heading); font-size: clamp(2rem, 6vw, 3.3rem); color: var(--hz-clay-dark); }
.exam-result__timing { display: flex; justify-content: center; gap: 1.5rem; margin: 1rem 0; color: rgb(32 30 29 / 68%); font-size: .86rem; }
.exam-result__warning { border-left: 4px solid var(--hz-clay); border-radius: var(--hz-radius-sm); background: #fff2eb; padding: .85rem 1rem; }
.exam-result__answers { display: grid; gap: .8rem; margin-top: 2rem; }
.exam-result__answers-heading { display: flex; align-items: end; justify-content: space-between; gap: 1rem; margin-bottom: .3rem; }
.exam-result__question { border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.15rem; }
.exam-result__question-heading { display: flex; justify-content: space-between; gap: .8rem; color: var(--hz-olive-dark); font-size: .78rem; font-weight: 800; }
.exam-result__question-heading strong { border-radius: 999px; padding: .25rem .6rem; }
.is-correct { background: rgb(122 138 94 / 20%); color: var(--hz-olive-dark); }
.is-incorrect { background: #fff2eb; color: #8c3d30; }
.exam-result__question h3 { margin-top: .65rem; font-size: 1.15rem; }
dl { display: grid; grid-template-columns: repeat(2, 1fr); gap: .7rem; margin: .9rem 0; }
dl div { border-radius: var(--hz-radius-sm); background: var(--hz-paper); padding: .7rem .8rem; }
dt { color: rgb(32 30 29 / 58%); font-size: .72rem; font-weight: 700; }
dd { margin: .25rem 0 0; font-weight: 800; }
.exam-result__explanation { margin: 0; border-left: 3px solid var(--hz-olive); padding-left: .8rem; line-height: 1.5; }
.exam-result__state { max-width: 40rem; margin: 4rem auto; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
@media (max-width: 650px) { .exam-result__scores { grid-template-columns: 1fr; } .exam-result__timing { display: grid; gap: .2rem; text-align: center; } dl { grid-template-columns: 1fr; } }
</style>
