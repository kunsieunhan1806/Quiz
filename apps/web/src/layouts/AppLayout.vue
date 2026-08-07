<script setup lang="ts">
import { computed, watch } from 'vue'
import { useRouter, RouterLink, RouterView } from 'vue-router'
import { useAuthStore } from '../features/auth/auth.store'

const auth = useAuthStore()
const router = useRouter()
const userInitial = computed(() => auth.user?.displayName.trim().charAt(0).toLocaleUpperCase() || '?')

watch(
  () => auth.user?.id ?? null,
  (userId) => {
    if (userId) void auth.syncBrowserTimezone()
  },
  { immediate: true },
)

async function logout(): Promise<void> {
  await auth.logout()
  await router.replace({ name: 'login' })
}
</script>

<template>
  <div data-testid="app-layout" data-exam-layout-root class="app-layout">
    <aside aria-label="Điều hướng học tập">
      <div class="layout-heading">
        <RouterLink class="brand" :to="{ name: 'dashboard' }">Hanzi</RouterLink>
        <RouterLink
          v-if="auth.user"
          data-testid="layout-user"
          class="layout-user"
          :to="{ name: 'profile' }"
        >
          <span class="layout-user__avatar" aria-hidden="true">{{ userInitial }}</span>
          <span class="layout-user__copy">
            <span>{{ auth.user.displayName }}</span>
            <small>Hồ sơ</small>
          </span>
        </RouterLink>
      </div>
      <nav aria-label="Điều hướng chính">
        <RouterLink :to="{ name: 'dashboard' }">Tổng quan</RouterLink>
        <RouterLink :to="{ name: 'explore' }">Khám phá</RouterLink>
        <RouterLink :to="{ name: 'decks' }">Bộ thẻ</RouterLink>
        <RouterLink data-testid="course-nav" :to="{ name: 'courses' }">Khóa học</RouterLink>
        <RouterLink :to="{ name: 'review' }">Ôn tập</RouterLink>
        <RouterLink :to="{ name: 'exam-setup' }">Thi thử HSK</RouterLink>
        <RouterLink :to="{ name: 'profile' }">Hồ sơ</RouterLink>
        <button type="button" class="logout" @click="logout">Đăng xuất</button>
      </nav>
    </aside>
    <main><RouterView /></main>
  </div>
</template>

<style scoped>
.app-layout { display: grid; min-height: 100vh; grid-template-columns: minmax(13rem, 18rem) 1fr; }
aside { border-right: 1px solid rgb(32 30 29 / 16%); padding: 2rem 1.25rem; }
.layout-heading { display: grid; gap: 1.25rem; }
.brand { color: var(--hz-ink); font-family: var(--hz-font-heading); font-size: 1.4rem; text-decoration: none; }
.layout-user { display: flex; align-items: center; gap: .65rem; color: var(--hz-ink); font-weight: 800; text-decoration: none; }
.layout-user__avatar { display: grid; width: 2.35rem; height: 2.35rem; flex: none; place-items: center; border-radius: 50%; background: var(--hz-clay); font-family: var(--hz-font-heading); }
.layout-user__copy { display: grid; }
.layout-user__copy small { color: var(--hz-olive-dark); font-size: .72rem; font-weight: 600; }
nav { display: grid; gap: .4rem; margin-top: 2rem; }
nav a { border-radius: var(--hz-radius-sm); padding: .65rem .75rem; text-decoration: none; }
nav a.router-link-active { background: var(--hz-surface); color: var(--hz-clay-dark); font-weight: 700; }
.logout { border: 0; border-radius: var(--hz-radius-sm); background: transparent; color: var(--hz-clay-dark); cursor: pointer; font-weight: 700; padding: .65rem .75rem; text-align: left; }
main { min-width: 0; padding: clamp(1.25rem, 4vw, 3rem); }
@media (max-width: 700px) { .app-layout { grid-template-columns: 1fr; } aside { border-right: 0; border-bottom: 1px solid rgb(32 30 29 / 16%); padding: 1.25rem; } .layout-heading { grid-template-columns: 1fr auto; align-items: center; } .layout-user > span:last-child { display: none; } nav { display: flex; flex-wrap: wrap; margin-top: 1rem; } }
</style>
