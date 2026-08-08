<script setup lang="ts">
import type { CourseProgressResponse, DashboardStats, SevenDayPoint } from '@hanzi/shared'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HCard from '../../components/ui/HCard.vue'
import { useAuthStore } from '../auth/auth.store'
import { useCourseStore } from '../courses/course.store'
import { dashboardApi } from './dashboard.api'

const auth = useAuthStore()
const courses = useCourseStore()
const stats = ref<DashboardStats | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
let generation = 0
let alive = true
let controller: AbortController | null = null
let progressController: AbortController | null = null

const authContext = computed(() => auth.user && auth.accessToken
  ? JSON.stringify([auth.refreshEpoch, auth.user.id, auth.user.timezone])
  : null)
const chartMaximum = computed(() => Math.max(1, ...(stats.value?.sevenDaySeries.map((point) => point.studiedMinutes) ?? [1])))
const isZero = computed(() => {
  const value = stats.value
  return Boolean(value
    && value.dueCount === 0
    && value.currentStreak === 0
    && value.studiedMinutesLastSevenDays === 0
    && value.attemptsLastSevenDays === 0
    && value.recentDecks.length === 0)
})
const courseResume = computed<CourseProgressResponse | null>(() => auth.isAuthenticated && courses.progress?.courseId === 'hsk1' ? courses.progress : null)
const resumeLesson = computed(() => {
  const value = courseResume.value
  const cursor = value?.enrollment.currentLessonId
  return cursor ? value.lessons.find((lesson) => lesson.lessonId === cursor) ?? null : null
})
const resumeLessonNumber = computed(() => Number(resumeLesson.value?.lessonId.match(/(\d+)$/)?.[1] ?? 0))
const resumeTarget = computed(() => resumeLesson.value
  ? { name: 'course-lesson', params: { courseId: courseResume.value!.courseId, lessonId: resumeLesson.value.lessonId } }
  : { name: 'course-overview', params: { courseId: courseResume.value!.courseId } })

function barHeight(point: SevenDayPoint): string {
  if (point.studiedMinutes === 0) return '0%'
  return `${Math.max(8, Math.round(100 * point.studiedMinutes / chartMaximum.value))}%`
}

function shortDate(date: string): string {
  const [, month = '', day = ''] = date.split('-')
  return `${day}/${month}`
}

async function load(): Promise<void> {
  const expectedAuthContext = authContext.value
  if (!expectedAuthContext) return
  const expectedGeneration = ++generation
  controller?.abort(new DOMException('Dashboard refreshed', 'AbortError'))
  const requestController = new AbortController()
  controller = requestController
  loading.value = true
  error.value = null
  try {
    const result = await dashboardApi.loadStats(requestController.signal)
    if (!alive || expectedGeneration !== generation || authContext.value !== expectedAuthContext) return
    stats.value = result
    progressController?.abort(new DOMException('Dashboard progress refreshed', 'AbortError'))
    const courseRequest = new AbortController()
    progressController = courseRequest
    courses.clearProgress('hsk1')
    void courses.loadProgress('hsk1', courseRequest.signal)
      .catch(() => undefined)
      .finally(() => { if (progressController === courseRequest) progressController = null })
  } catch (cause) {
    if (
      !alive
      || expectedGeneration !== generation
      || authContext.value !== expectedAuthContext
      || requestController.signal.aborted
    ) return
    error.value = cause instanceof Error && cause.message
      ? `Không thể tải tiến độ. ${cause.message}`
      : 'Không thể tải tiến độ. Vui lòng thử lại.'
  } finally {
    if (alive && expectedGeneration === generation && authContext.value === expectedAuthContext) loading.value = false
    if (controller === requestController) controller = null
  }
}

watch(authContext, (context) => {
  generation += 1
  controller?.abort(new DOMException('Authenticated dashboard context changed', 'AbortError'))
  controller = null
  progressController?.abort(new DOMException('Authenticated dashboard context changed', 'AbortError'))
  progressController = null
  stats.value = null
  error.value = null
  loading.value = Boolean(context)
  if (context) void load()
}, { immediate: true })

onBeforeUnmount(() => {
  alive = false
  generation += 1
  controller?.abort(new DOMException('Dashboard unmounted', 'AbortError'))
  progressController?.abort(new DOMException('Dashboard unmounted', 'AbortError'))
})

</script>

<template>
  <section class="dashboard" aria-labelledby="dashboard-title" :aria-busy="loading || undefined">
    <header class="dashboard__header">
      <div>
        <p class="dashboard__eyebrow">Tiến độ học tập</p>
        <h1 id="dashboard-title">Chào {{ auth.user?.displayName ?? 'bạn' }}</h1>
        <p>Những con số dưới đây được cập nhật trực tiếp từ phiên học đã lưu.</p>
      </div>
      <RouterLink data-testid="due-cta" class="dashboard__review" :to="{ name: 'review' }">
        Ôn {{ stats?.dueCount ?? 0 }} thẻ đến hạn
      </RouterLink>
    </header>

    <div v-if="loading" data-testid="dashboard-skeleton" class="dashboard__skeleton" role="status">
      <span class="sr-only">Đang tải tiến độ học tập…</span>
      <span v-for="index in 4" :key="index" aria-hidden="true" />
    </div>

    <div v-else-if="error" class="dashboard__error" role="alert">
      <p>{{ error }}</p>
      <HButton data-testid="dashboard-retry" type="button" @click="load">Thử tải lại</HButton>
    </div>

    <template v-else-if="stats">
      <p v-if="isZero" data-testid="dashboard-zero" class="dashboard__zero">
        Bắt đầu phiên học đầu tiên để tạo nhịp học của riêng bạn.
      </p>

      <div class="dashboard__metrics" aria-label="Số liệu học tập bảy ngày">
        <HCard data-testid="due-count"><strong>{{ stats.dueCount }}</strong><span>Thẻ đến hạn</span></HCard>
        <HCard data-testid="streak-count"><strong>{{ stats.currentStreak }}</strong><span>Ngày liên tiếp</span></HCard>
        <HCard data-testid="minute-total"><strong>{{ stats.studiedMinutesLastSevenDays }}</strong><span>Phút đã học</span></HCard>
        <HCard data-testid="attempt-total"><strong>{{ stats.attemptsLastSevenDays }}</strong><span>Lượt học</span></HCard>
      </div>

      <div class="dashboard__grid">
        <HCard class="dashboard__chart" aria-labelledby="seven-day-title">
          <div class="dashboard__section-heading">
            <div>
              <p class="dashboard__eyebrow">7 ngày gần đây</p>
              <h2 id="seven-day-title">Nhịp học mỗi ngày</h2>
            </div>
            <p data-testid="accuracy-value" class="dashboard__accuracy">
              <template v-if="stats.accuracyPercent === null">Chưa có câu quiz được chấm</template>
              <template v-else>Chính xác {{ stats.accuracyPercent }}%</template>
            </p>
          </div>
          <ol class="dashboard__bars" aria-label="Số phút và lượt học theo ngày">
            <li
              v-for="point in stats.sevenDaySeries"
              :key="point.date"
              data-testid="seven-day-bar"
              :data-date="point.date"
              :aria-label="`${point.date}: ${point.studiedMinutes} phút, ${point.attempts} lượt học`"
            >
              <span class="dashboard__bar-track" aria-hidden="true">
                <span class="dashboard__bar-fill" :style="{ height: barHeight(point) }" />
              </span>
              <span aria-hidden="true">{{ shortDate(point.date) }}</span>
              <small aria-hidden="true">{{ point.studiedMinutes }}p</small>
            </li>
          </ol>
        </HCard>

        <HCard class="dashboard__recent" aria-labelledby="recent-title">
          <p class="dashboard__eyebrow">Tiếp tục học</p>
          <h2 id="recent-title">Bộ thẻ gần đây</h2>
          <ul v-if="stats.recentDecks.length">
            <li v-for="deck in stats.recentDecks" :key="deck.id">
              <RouterLink data-testid="recent-deck" :to="{ name: 'deck-detail', params: { deckId: deck.id } }">
                <strong>{{ deck.title }}</strong>
                <span>{{ deck.cardCount }} thẻ · {{ deck.dueCount }} đến hạn</span>
              </RouterLink>
            </li>
          </ul>
          <p v-else>Chưa có bộ thẻ nào trong lịch sử học gần đây.</p>
        </HCard>

        <HCard v-if="courseResume" class="dashboard__course" aria-labelledby="continue-course-title">
          <p class="dashboard__eyebrow">Tiếp tục học</p>
          <h2 id="continue-course-title">HSK 1</h2>
          <p v-if="resumeLesson">Bài {{ resumeLessonNumber }} đang chờ bạn quay lại.</p>
          <p v-else>Xem lại lộ trình khóa học.</p>
          <p v-if="resumeLesson?.status === 'MASTERED'">Nắm vững</p>
          <RouterLink
            data-testid="continue-course"
            :to="resumeTarget"
          ><template v-if="resumeLesson">Tiếp tục Bài {{ resumeLessonNumber }}</template><template v-else>Mở lộ trình</template> <span aria-hidden="true">→</span></RouterLink>
        </HCard>
      </div>
    </template>
  </section>
</template>

<style scoped>
.dashboard { width: min(100%, 76rem); margin: 0 auto; }
.dashboard__header { display: flex; align-items: center; justify-content: space-between; gap: 1.5rem; margin-bottom: 1.5rem; }
.dashboard__header p { max-width: 48rem; margin: .45rem 0 0; }
.dashboard__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1, h2 { margin: 0; font-family: var(--hz-font-heading); line-height: 1.08; }
h1 { font-size: clamp(2.2rem, 6vw, 4.5rem); }
h2 { font-size: clamp(1.35rem, 3vw, 2rem); }
.dashboard__review { flex: none; border-radius: 999px; background: var(--hz-clay); padding: .9rem 1.25rem; font-family: var(--hz-font-heading); text-decoration: none; }
.dashboard__metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1rem; }
.dashboard__metrics :deep(.h-card) { display: grid; min-height: 8rem; align-content: center; gap: .25rem; }
.dashboard__metrics strong { color: var(--hz-clay-dark); font-family: var(--hz-font-heading); font-size: clamp(2rem, 5vw, 3.2rem); }
.dashboard__metrics span { color: var(--hz-olive-dark); font-weight: 700; }
.dashboard__grid { display: grid; grid-template-columns: minmax(0, 1.8fr) minmax(16rem, .8fr); gap: 1rem; margin-top: 1rem; }
.dashboard__section-heading { display: flex; align-items: start; justify-content: space-between; gap: 1rem; }
.dashboard__accuracy { margin: 0; border-radius: 999px; background: var(--hz-paper); padding: .55rem .8rem; color: var(--hz-olive-dark); font-size: .86rem; font-weight: 700; }
.dashboard__bars { display: grid; height: 15rem; grid-template-columns: repeat(7, minmax(0, 1fr)); align-items: end; gap: clamp(.35rem, 2vw, .8rem); margin: 1.5rem 0 0; padding: 0; list-style: none; }
.dashboard__bars li { display: grid; height: 100%; grid-template-rows: 1fr auto auto; gap: .25rem; align-items: end; color: var(--hz-olive-dark); text-align: center; }
.dashboard__bar-track { position: relative; display: block; width: 100%; height: 100%; overflow: hidden; border-radius: 999px 999px .35rem .35rem; background: rgb(122 138 94 / 15%); }
.dashboard__bar-fill { position: absolute; right: 0; bottom: 0; left: 0; min-height: .2rem; border-radius: inherit; background: linear-gradient(var(--hz-clay), var(--hz-clay-dark)); }
.dashboard__recent ul { display: grid; gap: .7rem; margin: 1.25rem 0 0; padding: 0; list-style: none; }
.dashboard__recent a, .dashboard__course a { display: grid; gap: .2rem; border-radius: var(--hz-radius-sm); background: rgb(245 234 216 / 70%); padding: .8rem; text-decoration: none; }
.dashboard__recent a:hover, .dashboard__course a:hover { background: var(--hz-paper); }
.dashboard__recent span { color: var(--hz-olive-dark); font-size: .85rem; }
.dashboard__course { display: grid; align-content: start; gap: .7rem; }
.dashboard__course > p:not(.dashboard__eyebrow) { margin: 0; color: var(--hz-olive-dark); line-height: 1.55; }
.dashboard__course a { width: fit-content; background: var(--hz-clay); font-weight: 800; }
.dashboard__skeleton { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1rem; }
.dashboard__skeleton > span:not(.sr-only) { min-height: 8rem; border-radius: var(--hz-radius-md); background: linear-gradient(100deg, var(--hz-surface), #f9f1e4, var(--hz-surface)); background-size: 200% 100%; animation: shimmer 1.2s infinite; }
.dashboard__error, .dashboard__zero { border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.5rem; }
.dashboard__error { max-width: 38rem; margin: 4rem auto; text-align: center; }
.dashboard__zero { border-left: 4px solid var(--hz-olive); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; }
@keyframes shimmer { to { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { .dashboard__skeleton > span { animation: none; } }
@media (max-width: 860px) {
  .dashboard__metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dashboard__grid { grid-template-columns: 1fr; }
}
@media (max-width: 580px) {
  .dashboard__header, .dashboard__section-heading { align-items: stretch; flex-direction: column; }
  .dashboard__review { align-self: start; }
  .dashboard__metrics { grid-template-columns: 1fr; }
  .dashboard__bars { height: 12rem; gap: .25rem; font-size: .72rem; }
}
</style>
