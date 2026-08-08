import { createRouter, createWebHistory, type RouteRecordRaw, type RouterScrollBehavior } from 'vue-router'
import AppLayout from '../layouts/AppLayout.vue'
import PublicLayout from '../layouts/PublicLayout.vue'
import LandingPage from '../pages/LandingPage.vue'
import NotFoundPage from '../pages/NotFoundPage.vue'
import LoginPage from '../features/auth/LoginPage.vue'
import RegisterPage from '../features/auth/RegisterPage.vue'
import DeckListPage from '../features/decks/DeckListPage.vue'
import DeckDetailPage from '../features/decks/DeckDetailPage.vue'
import DeckEditorPage from '../features/decks/DeckEditorPage.vue'
import ExplorePage from '../features/decks/ExplorePage.vue'
import DashboardPage from '../features/dashboard/DashboardPage.vue'
import ProfilePage from '../features/dashboard/ProfilePage.vue'
import FlashcardPage from '../features/study/FlashcardPage.vue'
import QuizPage from '../features/study/QuizPage.vue'
import ReviewPage from '../features/study/ReviewPage.vue'
import WritingPage from '../features/writing/WritingPage.vue'
import CourseListPage from '../features/courses/CourseListPage.vue'
import CourseOverviewPage from '../features/courses/CourseOverviewPage.vue'
import LessonPage from '../features/courses/LessonPage.vue'
import CheckpointPage from '../features/courses/CheckpointPage.vue'
import ExamSetupPage from '../features/exams/ExamSetupPage.vue'
import ExamPage from '../features/exams/ExamPage.vue'
import ExamResultPage from '../features/exams/ExamResultPage.vue'
import { useAuthStore } from '../features/auth/auth.store'
import { pinia } from './pinia'

const routes: RouteRecordRaw[] = [
  { path: '/', component: PublicLayout, children: [
    { path: '', name: 'landing', component: LandingPage },
    { path: 'login', name: 'login', component: LoginPage, meta: { guestOnly: true } },
    { path: 'register', name: 'register', component: RegisterPage, meta: { guestOnly: true } },
    { path: 'explore', name: 'explore', component: ExplorePage },
    { path: 'decks/:deckId', name: 'deck-detail', component: DeckDetailPage },
  ] },
  { path: '/app', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'dashboard', component: DashboardPage },
  ] },
  { path: '/decks', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'decks', component: DeckListPage },
    { path: 'new', name: 'deck-new', component: DeckEditorPage },
    { path: ':deckId/edit', name: 'deck-edit', component: DeckEditorPage },
  ] },
  { path: '/study', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: ':deckId/flashcards', name: 'study-flashcards', component: FlashcardPage },
    { path: ':deckId/quiz', name: 'study-quiz', component: QuizPage },
  ] },
  { path: '/review', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'review', component: ReviewPage },
  ] },
  { path: '/write', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: ':deckId', name: 'study-writing', component: WritingPage },
  ] },
  { path: '/courses', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'courses', component: CourseListPage },
    { path: ':courseId', name: 'course-overview', component: CourseOverviewPage },
    { path: ':courseId/lessons/:lessonId', name: 'course-lesson', component: LessonPage },
    { path: ':courseId/checkpoints/:checkpointId', name: 'course-checkpoint', component: CheckpointPage },
  ] },
  { path: '/profile', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'profile', component: ProfilePage },
  ] },
  { path: '/exams', component: AppLayout, meta: { requiresAuth: true }, children: [
    { path: '', name: 'exam-setup', component: ExamSetupPage },
    { path: ':attemptId', name: 'exam', component: ExamPage },
    { path: ':attemptId/result', name: 'exam-result', component: ExamResultPage },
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
