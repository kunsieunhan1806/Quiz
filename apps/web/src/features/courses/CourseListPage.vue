<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HCard from '../../components/ui/HCard.vue'
import { CourseContextInvalidated, useCourseStore } from './course.store'

const store = useCourseStore()
const pageError = ref<string | null>(null)
let alive = true
let controller: AbortController | null = null

async function load(): Promise<void> {
  controller?.abort()
  const request = new AbortController()
  controller = request
  pageError.value = null
  try {
    await store.loadCatalog(request.signal)
  } catch (cause) {
    if (alive && !request.signal.aborted && !(cause instanceof CourseContextInvalidated)) pageError.value = 'Không thể tải danh sách khóa học. Vui lòng thử lại.'
  }
}

onMounted(() => { void load() })
onBeforeUnmount(() => { alive = false; controller?.abort() })
</script>

<template>
  <main class="courses" aria-labelledby="courses-title" :aria-busy="store.loading || undefined">
    <header class="courses__header">
      <p class="courses__eyebrow">Lộ trình tiếng Trung</p>
      <h1 id="courses-title">Khóa học</h1>
      <p>Học từng bài ngắn, có hướng dẫn rõ ràng và giữ tiến độ của riêng bạn.</p>
    </header>

    <p v-if="store.loading" class="courses__status" role="status">Đang tải khóa học…</p>
    <section v-else-if="pageError" class="courses__message" role="alert" aria-live="assertive">
      <p>{{ pageError }}</p>
      <HButton data-testid="course-list-retry" type="button" @click="load">Thử tải lại</HButton>
    </section>
    <section v-else-if="store.catalog.length" class="courses__grid" aria-label="Danh sách khóa học">
      <HCard v-for="course in store.catalog" :key="course.id" class="course-card">
        <p class="courses__eyebrow">{{ course.lessonCount }} bài học</p>
        <h2>{{ course.title }}</h2>
        <p>Khám phá lộ trình học theo từng chặng, bắt đầu từ bài đang mở.</p>
        <RouterLink :data-testid="`course-card-${course.id}`" :to="{ name: 'course-overview', params: { courseId: course.id } }">Xem lộ trình <span aria-hidden="true">→</span></RouterLink>
      </HCard>
    </section>
    <section v-else class="courses__message" aria-labelledby="courses-empty-title">
      <h2 id="courses-empty-title">Chưa có khóa học</h2>
      <p>Danh sách khóa học sẽ xuất hiện ở đây khi sẵn sàng.</p>
    </section>
  </main>
</template>

<style scoped>
.courses { width: min(100%, 72rem); margin: 0 auto; }
.courses__header { max-width: 44rem; }
.courses__header > p:last-child { color: var(--hz-olive-dark); line-height: 1.6; }
.courses__eyebrow { margin: 0 0 .4rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
h1, h2 { font-family: var(--hz-font-heading); }
h1 { margin: 0; font-size: clamp(2.3rem, 7vw, 4.7rem); }
h2 { margin: 0; font-size: clamp(1.45rem, 3vw, 2rem); }
.courses__grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr)); gap: 1rem; margin-top: 2rem; }
.course-card { display: grid; gap: .8rem; }
.course-card > p:not(.courses__eyebrow) { margin: 0; color: var(--hz-olive-dark); line-height: 1.55; }
.course-card a { width: fit-content; border-radius: 999px; background: var(--hz-clay); padding: .68rem 1rem; font-weight: 800; text-decoration: none; }
.course-card a:hover { background: var(--hz-clay-dark); color: var(--hz-paper); }
.courses__status, .courses__message { max-width: 38rem; margin-top: 2rem; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.35rem; }
.courses__message { border-left: 4px solid var(--hz-olive); }
@media (max-width: 700px) { .courses__grid { grid-template-columns: 1fr; } }
</style>
