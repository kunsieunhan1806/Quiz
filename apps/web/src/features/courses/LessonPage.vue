<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import { CourseContextInvalidated, useCourseStore } from './course.store'

const route = useRoute()
const store = useCourseStore()
const pageError = ref<string | null>(null)
let alive = true
let controller: AbortController | null = null
const courseId = computed(() => String(route.params.courseId))
const lessonId = computed(() => String(route.params.lessonId))

async function load(): Promise<void> {
  controller?.abort()
  const request = new AbortController()
  controller = request
  pageError.value = null
  try { await store.loadLesson(courseId.value, lessonId.value, request.signal) } catch (cause) {
    if (alive && !request.signal.aborted && !(cause instanceof CourseContextInvalidated)) pageError.value = 'Không thể tải bài học. Vui lòng thử lại.'
  }
}
watch([courseId, lessonId], () => { if (alive) void load() })
onMounted(() => { void load() })
onBeforeUnmount(() => { alive = false; controller?.abort() })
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
        <h2>Hành trình bài học</h2>
        <ol>
          <li v-for="step in store.lesson.lesson.steps" :key="step.id" data-testid="lesson-step-label">{{ step.title }}</li>
        </ol>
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
