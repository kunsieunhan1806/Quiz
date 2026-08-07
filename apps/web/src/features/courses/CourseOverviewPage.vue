<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HCard from '../../components/ui/HCard.vue'
import { CourseContextInvalidated, useCourseStore } from './course.store'

type RoadmapLesson = { number: number; title: string; stage: number }
const roadmap: RoadmapLesson[] = [
  { number: 1, title: 'Xin chào', stage: 1 }, { number: 2, title: 'Gia đình', stage: 1 }, { number: 3, title: 'Họ và tên', stage: 1 }, { number: 4, title: 'Bạn làm gì?', stage: 1 }, { number: 5, title: 'Gia đình tôi', stage: 1 },
  { number: 6, title: 'Buổi sáng tốt lành', stage: 2 }, { number: 7, title: 'Bạn ăn gì?', stage: 2 }, { number: 8, title: 'Mua sắm', stage: 2 }, { number: 9, title: 'Thời gian', stage: 2 }, { number: 10, title: 'Ở đâu?', stage: 2 },
  { number: 11, title: 'Trường học', stage: 3 }, { number: 12, title: 'Thời tiết', stage: 3 }, { number: 13, title: 'Đi lại', stage: 3 }, { number: 14, title: 'Cơ thể', stage: 3 }, { number: 15, title: 'Ôn tập HSK 1', stage: 3 },
]
const stageTitles = ['Làm quen', 'Giao tiếp hằng ngày', 'Củng cố HSK 1']
const route = useRoute()
const store = useCourseStore()
const pageError = ref<string | null>(null)
let alive = true
let controller: AbortController | null = null
const courseId = computed(() => String(route.params.courseId))

function lessonId(number: number): string { return `hsk1-lesson-${String(number).padStart(2, '0')}` }
async function load(): Promise<void> {
  controller?.abort()
  const request = new AbortController()
  controller = request
  pageError.value = null
  try { await store.loadCourse(courseId.value, request.signal) } catch (cause) {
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
      <p class="overview__eyebrow">Lộ trình 15 bài</p>
      <h1 id="course-title">{{ store.course?.title ?? 'Khóa học' }}</h1>
      <p>Đi theo nhịp độ của bạn. Bài 1 đã sẵn sàng; các bài tiếp theo sẽ được bổ sung dần.</p>
    </header>
    <p v-if="store.loading" class="overview__status" role="status">Đang tải lộ trình…</p>
    <section v-else-if="pageError" class="overview__message" role="alert">
      <p>{{ pageError }}</p>
      <HButton type="button" @click="load">Thử tải lại</HButton>
    </section>
    <section v-else class="roadmap" aria-label="Lộ trình HSK 1">
      <section v-for="(stageTitle, index) in stageTitles" :key="stageTitle" :data-testid="`roadmap-stage-${index + 1}`" class="roadmap__stage" :aria-labelledby="`stage-${index + 1}-title`">
        <header><p class="overview__eyebrow">Chặng {{ index + 1 }}</p><h2 :id="`stage-${index + 1}-title`">{{ stageTitle }}</h2></header>
        <ol class="roadmap__lessons">
          <li v-for="lesson in roadmap.filter((item) => item.stage === index + 1)" :key="lesson.number">
            <RouterLink v-if="lesson.number === 1" :data-testid="`lesson-card-${lesson.number}`" class="lesson-card lesson-card--open" :to="{ name: 'course-lesson', params: { courseId, lessonId: lessonId(lesson.number) } }">
              <span class="lesson-card__number">Bài {{ lesson.number }}</span><strong>{{ lesson.title }}</strong><span>Mở bài học <span aria-hidden="true">→</span></span>
            </RouterLink>
            <article v-else :data-testid="`lesson-card-${lesson.number}`" class="lesson-card">
              <span class="lesson-card__number">Bài {{ lesson.number }}</span><strong>{{ lesson.title }}</strong><span data-testid="coming-soon" class="lesson-card__soon">Sắp bổ sung</span>
            </article>
          </li>
        </ol>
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
.lesson-card { display: grid; min-height: 10rem; align-content: space-between; gap: .8rem; border: 1px solid rgb(32 30 29 / 14%); border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1rem; color: var(--hz-ink); }
a.lesson-card { text-decoration: none; }
.lesson-card--open { border-color: var(--hz-clay); background: linear-gradient(145deg, var(--hz-surface), var(--hz-paper)); box-shadow: 0 .5rem 1.5rem rgb(73 45 33 / 10%); }
.lesson-card--open:hover { transform: translateY(-2px); }
.lesson-card__number { color: var(--hz-olive-dark); font-size: .8rem; font-weight: 800; }
.lesson-card__soon { width: fit-content; border-radius: 999px; background: var(--hz-paper); padding: .35rem .55rem; color: var(--hz-olive-dark); font-size: .78rem; font-weight: 800; }
.overview__status, .overview__message { max-width: 38rem; margin-top: 2rem; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.35rem; }
.overview__message { border-left: 4px solid var(--hz-olive); }
@media (max-width: 900px) { .roadmap__lessons { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 700px) { .roadmap__lessons { grid-template-columns: 1fr; } .lesson-card { min-height: auto; } }
</style>
