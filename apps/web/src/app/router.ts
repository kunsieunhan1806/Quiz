import { createRouter, createWebHistory, type RouteRecordRaw, type RouterScrollBehavior } from 'vue-router'
import AppLayout from '../layouts/AppLayout.vue'
import PublicLayout from '../layouts/PublicLayout.vue'
import LandingPage from '../pages/LandingPage.vue'
import NotFoundPage from '../pages/NotFoundPage.vue'
import LoginPage from '../features/auth/LoginPage.vue'
import RegisterPage from '../features/auth/RegisterPage.vue'
import { useAuthStore } from '../features/auth/auth.store'
import { pinia } from './pinia'

const PlaceholderPage = { template: '<section><h1>Đang cập nhật</h1></section>' }

const routes: RouteRecordRaw[] = [
  { path: '/', component: PublicLayout, children: [
    { path: '', name: 'landing', component: LandingPage },
    { path: 'login', name: 'login', component: LoginPage, meta: { guestOnly: true } },
    { path: 'register', name: 'register', component: RegisterPage, meta: { guestOnly: true } },
  ] },
  { path: '/app', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'dashboard', component: PlaceholderPage },
    { path: 'explore', name: 'explore', component: PlaceholderPage },
    { path: 'decks', name: 'decks', component: PlaceholderPage },
    { path: 'decks/new', name: 'deck-new', component: PlaceholderPage },
    { path: 'decks/:deckId', name: 'deck-detail', component: PlaceholderPage },
    { path: 'decks/:deckId/edit', name: 'deck-edit', component: PlaceholderPage },
    { path: 'profile', name: 'profile', component: PlaceholderPage },
  ] },
  { path: '/:pathMatch(.*)*', component: NotFoundPage },
]

const scrollBehavior: RouterScrollBehavior = (to, _from, savedPosition) => {
  if (savedPosition) return savedPosition
  if (to.hash) return { el: to.hash }
  return { top: 0 }
}

export const router = createRouter({ history: createWebHistory(), routes, scrollBehavior })

router.beforeEach(async (to) => {
  const auth = useAuthStore(pinia)
  await auth.bootstrap()
  if (to.matched.some((record) => record.meta.requiresAuth) && !auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  if (to.matched.some((record) => record.meta.guestOnly) && auth.isAuthenticated) return { name: 'dashboard' }
  return true
})
