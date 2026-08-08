<script setup lang="ts">
import type { CourseDetailResponse, CourseProgressResponse } from '@hanzi/shared'
import { RouterLink } from 'vue-router'

defineProps<{
  courseId: string
  checkpoint: CourseDetailResponse['checkpoints'][number]
  state: CourseProgressResponse['checkpoints'][number]['state']
  recommendAfter: number
}>()

const statusCopy: Record<CourseProgressResponse['checkpoints'][number]['state'], string> = {
  NOT_STARTED: 'Chưa bắt đầu',
  IN_PROGRESS: 'Đang làm',
  NEEDS_REVIEW: 'Cần ôn lại',
  COMPLETED: 'Đã hoàn thành',
  MASTERED: 'Đã nắm vững',
}
</script>

<template>
  <RouterLink
    :data-testid="`checkpoint-${checkpoint.id}`"
    class="checkpoint-card"
    :to="{ name: 'course-checkpoint', params: { courseId, checkpointId: checkpoint.id } }"
  >
    <span class="checkpoint-card__eyebrow">Checkpoint {{ checkpoint.order }}</span>
    <strong>{{ checkpoint.titleVi }}</strong>
    <span>{{ checkpoint.description }}</span>
    <span>Khuyến nghị sau Bài {{ recommendAfter }}</span>
    <span class="checkpoint-card__status">{{ statusCopy[state] }}</span>
  </RouterLink>
</template>

<style scoped>
.checkpoint-card { display: grid; gap: .6rem; border: 1px solid var(--hz-olive); border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1rem; color: var(--hz-ink); text-decoration: none; }
.checkpoint-card:hover { transform: translateY(-2px); }
.checkpoint-card__eyebrow { color: var(--hz-clay-dark); font-size: .78rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
.checkpoint-card__status { width: fit-content; border-radius: 999px; background: var(--hz-paper); padding: .35rem .6rem; font-size: .8rem; font-weight: 800; }
</style>
