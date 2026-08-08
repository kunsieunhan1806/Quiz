<script setup lang="ts">
import type { CourseAssessmentAttemptResponse, CourseAssessmentResultResponse } from '@hanzi/shared'
import { computed } from 'vue'
import CourseAudioPlayer from './CourseAudioPlayer.vue'

const props = defineProps<{
  attempt: CourseAssessmentAttemptResponse | null
  result: CourseAssessmentResultResponse | null
  loading: boolean
  error: string | null
}>()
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
</script>

<template>
  <section>
    <h2>Kiểm tra cuối bài</h2>
    <button v-if="!attempt" type="button" :disabled="loading" @click="$emit('start')">Bắt đầu kiểm tra</button>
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
  </section>
</template>
