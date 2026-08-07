<script setup lang="ts">
import type { StartExamInput } from '@hanzi/shared'
import { computed, onBeforeUnmount, ref } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import { useAuthStore } from '../auth/auth.store'
import { createSpeechAdapter } from '../study/speech'
import { ExamContextInvalidated, useExamStore } from './exam.store'

const levels = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'] as const
const auth = useAuthStore()
const exams = useExamStore()
const router = useRouter()
const speech = createSpeechAdapter(window)
const questionCount = ref<10 | 20>(10)
const starting = ref(false)
const startError = ref<string | null>(null)
let alive = true
let navigatingToAttempt = false

const canStart = computed(() => speech.supported && !starting.value)

async function startExam(): Promise<void> {
  if (!canStart.value) return
  const expectedUserId = auth.user?.id
  if (!expectedUserId) return
  const input: StartExamInput = { hskLevel: 'HSK1', questionCount: questionCount.value }
  starting.value = true
  startError.value = null
  try {
    const attempt = await exams.start(input)
    if (!alive || auth.user?.id !== expectedUserId || exams.activeAttempt?.attemptId !== attempt.attemptId) return
    navigatingToAttempt = true
    await router.push({ name: 'exam', params: { attemptId: attempt.attemptId } })
  } catch (cause) {
    if (!alive || cause instanceof ExamContextInvalidated) return
    startError.value = cause instanceof Error && cause.message
      ? cause.message
      : 'Không thể tạo bài luyện. Vui lòng thử lại.'
  } finally {
    if (alive) starting.value = false
  }
}

onBeforeRouteLeave(() => {
  if (starting.value && !navigatingToAttempt) exams.reset()
  return true
})

onBeforeUnmount(() => {
  alive = false
  speech.cancel()
  if (starting.value && !navigatingToAttempt) exams.reset()
})
</script>

<template>
  <section data-testid="exam-setup-page" class="exam-setup" aria-labelledby="exam-setup-title">
    <header class="exam-setup__header">
      <p class="exam-setup__eyebrow">HSK 1 · Luyện nghe &amp; đọc</p>
      <h1 id="exam-setup-title">Bài luyện mô phỏng HSK</h1>
      <p class="exam-setup__intro">Chọn một phiên ngắn, làm liền mạch với đồng hồ theo máy chủ và xem giải thích sau khi nộp.</p>
      <p class="exam-setup__disclaimer">Không phải đề thi HSK chính thức</p>
    </header>

    <form class="exam-setup__form" @submit.prevent="startExam">
      <fieldset>
        <legend>Trình độ</legend>
        <div class="exam-setup__levels">
          <button
            v-for="(level, index) in levels"
            :key="level"
            type="button"
            :data-testid="`exam-level-${level.toLowerCase()}`"
            :class="{ 'is-active': index === 0 }"
            :disabled="index !== 0"
            :aria-pressed="index === 0"
          >HSK {{ index + 1 }}</button>
        </div>
        <p class="exam-setup__hint">HSK 2–6 sẽ được mở trong các phiên bản sau.</p>
      </fieldset>

      <fieldset>
        <legend>Độ dài bài luyện</legend>
        <div class="exam-setup__lengths">
          <label :class="{ 'is-selected': questionCount === 10 }">
            <input v-model="questionCount" name="question-count" type="radio" :value="10">
            <span><strong>10 câu · 10 phút</strong><small>5 nghe · 5 đọc</small></span>
          </label>
          <label :class="{ 'is-selected': questionCount === 20 }">
            <input v-model="questionCount" name="question-count" type="radio" :value="20">
            <span><strong>20 câu · 20 phút</strong><small>10 nghe · 10 đọc</small></span>
          </label>
        </div>
      </fieldset>

      <p v-if="!speech.supported" data-testid="speech-unavailable" class="exam-setup__notice" role="alert">
        Cần trình duyệt hỗ trợ phát âm tiếng Trung để bắt đầu bài luyện mới. Bạn vẫn có thể mở lại một bài đang làm.
      </p>
      <p v-if="startError" class="exam-setup__error" role="alert">{{ startError }}</p>
      <p v-if="starting" role="status">Đang tạo bài luyện an toàn…</p>

      <HButton
        data-testid="start-exam"
        type="submit"
        size="lg"
        :disabled="!canStart"
      >{{ starting ? 'Đang chuẩn bị…' : 'Bắt đầu bài luyện' }}</HButton>
    </form>
  </section>
</template>

<style scoped>
.exam-setup { width: min(100%, 64rem); margin: 0 auto; }
.exam-setup__header { max-width: 45rem; margin: 1rem auto 2rem; text-align: center; }
.exam-setup__eyebrow { margin: 0 0 .45rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1 { margin: 0; font-family: var(--hz-font-heading); font-size: clamp(2rem, 6vw, 3.8rem); line-height: 1.04; }
.exam-setup__intro { margin: 1rem auto .7rem; color: rgb(32 30 29 / 74%); font-size: 1.05rem; line-height: 1.55; }
.exam-setup__disclaimer { display: inline-flex; margin: .3rem 0 0; border-radius: 999px; background: rgb(122 138 94 / 16%); color: var(--hz-olive-dark); padding: .45rem .85rem; font-size: .78rem; font-weight: 800; }
.exam-setup__form { display: grid; gap: 1.35rem; border-radius: var(--hz-radius-lg); background: var(--hz-surface); padding: clamp(1.25rem, 4vw, 2.25rem); box-shadow: var(--hz-shadow-lg); }
fieldset { min-width: 0; margin: 0; border: 0; padding: 0; }
legend { margin-bottom: .8rem; font-family: var(--hz-font-heading); font-size: 1.08rem; }
.exam-setup__levels { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: .55rem; }
.exam-setup__levels button { min-height: 3.1rem; border: 1px solid rgb(32 30 29 / 16%); border-radius: 999px; background: var(--hz-paper); color: var(--hz-ink); font-weight: 800; }
.exam-setup__levels button.is-active { border-color: var(--hz-clay); background: var(--hz-clay); }
.exam-setup__levels button:disabled:not(.is-active) { opacity: .48; }
.exam-setup__hint { margin: .6rem 0 0; color: rgb(32 30 29 / 60%); font-size: .8rem; }
.exam-setup__lengths { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .8rem; }
.exam-setup__lengths label { display: flex; align-items: center; gap: .8rem; border: 1px solid rgb(32 30 29 / 18%); border-radius: var(--hz-radius-md); background: var(--hz-paper); padding: 1rem; cursor: pointer; }
.exam-setup__lengths label.is-selected { border-color: var(--hz-olive-dark); box-shadow: inset 0 0 0 1px var(--hz-olive-dark); }
.exam-setup__lengths span { display: grid; gap: .2rem; }
.exam-setup__lengths small { color: var(--hz-olive-dark); }
.exam-setup__notice, .exam-setup__error { margin: 0; border-left: 4px solid var(--hz-clay); border-radius: var(--hz-radius-sm); background: #fff2eb; padding: .8rem 1rem; }
.exam-setup__form > .h-button { justify-self: center; }
@media (max-width: 700px) { .exam-setup__levels { grid-template-columns: repeat(3, 1fr); } .exam-setup__lengths { grid-template-columns: 1fr; } }
</style>
