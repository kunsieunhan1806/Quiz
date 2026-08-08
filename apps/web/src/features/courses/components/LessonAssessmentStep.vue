<script setup lang="ts">
import type { CourseAssessmentAttemptResponse, CourseAssessmentResultResponse } from '@hanzi/shared'
import { computed } from 'vue'
import CourseAudioPlayer from './CourseAudioPlayer.vue'

const props = withDefaults(defineProps<{
  attempt: CourseAssessmentAttemptResponse | null
  result: CourseAssessmentResultResponse | null
  loading: boolean
  error: string | null
  title?: string
  startLabel?: string
}>(), {
  title: 'Kiểm tra cuối bài',
  startLabel: 'Bắt đầu hoặc tiếp tục kiểm tra',
})
const emit = defineEmits<{
  start: []
  answer: [index: number, optionId: string]
  submit: []
  audioError: [message: string]
}>()
const complete = computed(() => props.result?.status === 'SUBMITTED')
const resultCopy = computed(() => props.result?.lessonStatus === 'NEEDS_REVIEW'
  ? 'Cần ôn lại'
  : props.result?.lessonStatus === 'COMPLETED' ? 'Đã hoàn thành' : 'Đã nắm vững')

function choose(index: number, optionId: string): void {
  if (props.loading || complete.value) return
  emit('answer', index, optionId)
}
function optionText(question: CourseAssessmentResultResponse['questions'][number], optionId: string | null): string {
  return question.options.find((option) => option.id === optionId)?.text ?? 'Chưa trả lời'
}
</script>

<template>
  <section>
    <h2>{{ title }}</h2>
    <button v-if="!attempt" type="button" :disabled="loading" @click="$emit('start')">{{ startLabel }}</button>
    <p v-if="loading" role="status">Đang tải kiểm tra…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="attempt">
      <article v-for="question in attempt.questions" :key="question.id">
        <h3>{{ question.index + 1 }}. {{ question.prompt }}</h3>
        <CourseAudioPlayer :audio="question.audio" @error="$emit('audioError', $event)" />
        <label v-for="option in question.options" :key="option.id">
          <input
            type="radio"
            :name="question.id"
            :checked="question.selectedOptionId === option.id"
            :disabled="loading || complete"
            @click.prevent="choose(question.index, option.id)"
          >{{ option.text }}
        </label>
      </article>
      <button v-if="!complete" type="button" :disabled="loading" @click="$emit('submit')">Nộp bài</button>
    </template>
    <p v-if="result" data-testid="assessment-result">{{ resultCopy }}. Kết quả do máy chủ chấm: {{ result.score }}%</p>
    <ol v-if="result" data-testid="assessment-review">
      <li v-for="question in result.questions" :key="question.id">
        <h3>{{ question.index + 1 }}. {{ question.prompt }}</h3>
        <CourseAudioPlayer
          v-if="!attempt?.questions.some((attemptQuestion) => attemptQuestion.id === question.id)"
          :audio="question.audio"
          @error="$emit('audioError', $event)"
        />
        <p>{{ question.isCorrect ? 'Trả lời đúng' : 'Cần xem lại' }}</p>
        <p>Đáp án đã chọn: {{ optionText(question, question.selectedOptionId) }}</p>
        <p>Đáp án đúng: {{ optionText(question, question.correctOptionId) }}</p>
        <p>{{ question.explanation }}</p>
      </li>
    </ol>
  </section>
</template>
