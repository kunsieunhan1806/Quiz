<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import { CourseApiError } from './course.api'
import { CourseContextInvalidated, useCourseStore } from './course.store'
import CheckpointCard from './components/CheckpointCard.vue'

const route = useRoute()
const store = useCourseStore()
const pageError = ref<string | null>(null)
let alive = true
let controller: AbortController | null = null
const courseId = computed(() => String(route.params.courseId))
const plannedLessonCount = computed(() => store.course?.stages.reduce((total, stage) => total + stage.lessons.length, 0) ?? 0)
const activeProgress = computed(() => store.progress?.courseId === courseId.value ? store.progress : null)
const lessonStatus = (lessonId: string) => activeProgress.value?.lessons.find((lesson) => lesson.lessonId === lessonId)?.status
const checkpointState = (checkpointId: string) => activeProgress.value?.checkpoints.find((checkpoint) => checkpoint.checkpointId === checkpointId)?.state ?? 'NOT_STARTED'
const lessonOrder = (lessonId: string) => store.course?.lessons.find((lesson) => lesson.id === lessonId)?.order ?? 0
const checkpointRecommendation = (lessonIds: string[]) => Math.max(0, ...lessonIds.map(lessonOrder))
const checkpointsForStage = (stageLessonOrders: number[]) => {
  const lastOrder = Math.max(0, ...stageLessonOrders)
  return store.course?.checkpoints
    .filter((checkpoint) => checkpointRecommendation(checkpoint.lessonIds) === lastOrder)
    .toSorted((left, right) => left.order - right.order) ?? []
}

async function load(): Promise<void> {
  controller?.abort()
  const request = new AbortController()
  controller = request
  pageError.value = null
  store.clearProgress(courseId.value)
  try { await store.loadCourse(courseId.value, request.signal); try { await store.loadProgress(courseId.value, request.signal) } catch (cause) { if (!(cause instanceof CourseApiError && cause.code === 'COURSE_ENROLLMENT_NOT_FOUND')) throw cause } } catch (cause) {
    if (alive && !request.signal.aborted && !(cause instanceof CourseContextInvalidated)) pageError.value = 'Không thể tải lộ trình khóa học. Vui lòng thử lại.'
  }
}
watch(courseId, () => { if (alive) void load() })
onMounted(() => { void load() })
onBeforeUnmount(() => { alive = false; controller?.abort() })
</script>

<template>
  <main class="overview" aria-labelledby="course-title" :aria-busy="store.loading || undefined">
    <header class="overview__header">
      <RouterLink class="overview__back" :to="{ name: 'courses' }">← Tất cả khóa học</RouterLink>
      <p class="overview__eyebrow">Lộ trình {{ plannedLessonCount }} bài</p>
      <h1 id="course-title">{{ store.course?.title ?? 'Khóa học' }}</h1>
      <p>Đi theo nhịp độ của bạn. Nội dung đang mở luôn được hiển thị rõ ràng trên lộ trình.</p>
    </header>
    <p v-if="store.loading" class="overview__status" role="status">Đang tải lộ trình…</p>
    <section v-else-if="pageError" class="overview__message" role="alert">
      <p>{{ pageError }}</p><HButton type="button" @click="load">Thử tải lại</HButton>
    </section>
    <section v-else-if="store.course" class="roadmap" aria-label="Lộ trình khóa học">
      <section v-for="stage in store.course.stages" :key="stage.id" :data-testid="`roadmap-stage-${stage.id}`" class="roadmap__stage" :aria-labelledby="`stage-${stage.id}-title`">
        <header><p class="overview__eyebrow">Chặng {{ stage.order }}</p><h2 :id="`stage-${stage.id}-title`">{{ stage.titleVi }}</h2></header>
        <ol class="roadmap__lessons">
          <li v-for="lesson in stage.lessons" :key="lesson.id">
            <RouterLink v-if="lesson.available" :data-testid="`lesson-card-${lesson.id}`" class="lesson-card lesson-card--open" :to="{ name: 'course-lesson', params: { courseId, lessonId: lesson.id } }">
              <span class="lesson-card__number">Bài {{ lesson.order }}</span><strong>{{ lesson.titleVi }}</strong><span>Mở bài học <span aria-hidden="true">→</span></span>
              <span v-if="lessonStatus(lesson.id) === 'MASTERED'">Nắm vững</span>
            </RouterLink>
            <article v-else :data-testid="`lesson-card-${lesson.id}`" class="lesson-card">
              <span class="lesson-card__number">Bài {{ lesson.order }}</span><strong>{{ lesson.titleVi }}</strong><span data-testid="coming-soon" class="lesson-card__soon">Sắp bổ sung</span>
            </article>
          </li>
        </ol>
        <ul class="roadmap__checkpoints" aria-label="Các checkpoint">
          <li v-for="checkpoint in checkpointsForStage(stage.lessons.map((lesson) => lesson.order))" :key="checkpoint.id">
            <CheckpointCard
              :course-id="courseId"
              :checkpoint="checkpoint"
              :state="checkpointState(checkpoint.id)"
              :recommend-after="checkpointRecommendation(checkpoint.lessonIds)"
            />
          </li>
        </ul>
      </section>
    </section>
  </main>
</template>

<style scoped>
.overview { width: min(100%, 76rem); margin: 0 auto; }
.overview__header { max-width: 48rem; }
.overview__header > p:last-child { color: var(--hz-olive-dark); line-height: 1.6; }
.overview__back { display: inline-block; margin-bottom: 1.5rem; font-weight: 800; }
.overview__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1, h2 { margin: 0; font-family: var(--hz-font-heading); }
h1 { font-size: clamp(2.3rem, 7vw, 4.7rem); }
h2 { font-size: clamp(1.45rem, 3vw, 2.1rem); }
.roadmap { display: grid; gap: 2rem; margin-top: 2rem; }
.roadmap__stage { border-top: 1px solid rgb(32 30 29 / 16%); padding-top: 1.5rem; }
.roadmap__lessons { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: .8rem; margin: 1rem 0 0; padding: 0; list-style: none; }
.roadmap__checkpoints { display: grid; gap: .8rem; margin: .8rem 0 0; padding: 0; list-style: none; }
.lesson-card { display: grid; min-height: 10rem; align-content: space-between; gap: .8rem; border: 1px solid rgb(32 30 29 / 14%); border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1rem; color: var(--hz-ink); }
a.lesson-card { text-decoration: none; }.lesson-card--open { border-color: var(--hz-clay); background: linear-gradient(145deg, var(--hz-surface), var(--hz-paper)); box-shadow: 0 .5rem 1.5rem rgb(73 45 33 / 10%); }.lesson-card--open:hover { transform: translateY(-2px); }
.lesson-card__number { color: var(--hz-olive-dark); font-size: .8rem; font-weight: 800; }.lesson-card__soon { width: fit-content; border-radius: 999px; background: var(--hz-paper); padding: .35rem .55rem; color: var(--hz-olive-dark); font-size: .78rem; font-weight: 800; }
.overview__status, .overview__message { max-width: 38rem; margin-top: 2rem; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.35rem; }.overview__message { border-left: 4px solid var(--hz-olive); }
@media (max-width: 900px) { .roadmap__lessons { grid-template-columns: repeat(2, minmax(0, 1fr)); } } @media (max-width: 700px) { .roadmap__lessons { grid-template-columns: 1fr; } .lesson-card { min-height: auto; } }
</style>
