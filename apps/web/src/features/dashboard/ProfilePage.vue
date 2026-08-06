<script setup lang="ts">
import type { DashboardStats, UpdateUserInput } from '@hanzi/shared'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HCard from '../../components/ui/HCard.vue'
import HInput from '../../components/ui/HInput.vue'
import { useAuthStore } from '../auth/auth.store'
import { dashboardApi } from './dashboard.api'

const auth = useAuthStore()
const router = useRouter()
const displayName = ref(auth.user?.displayName ?? '')
const timezone = ref(auth.user?.timezone ?? '')
const displayNameDirty = ref(false)
const timezoneDirty = ref(false)
const stats = ref<DashboardStats | null>(null)
const loadingStats = ref(true)
const statsError = ref<string | null>(null)
const saving = ref(false)
const saveStatus = ref<string | null>(null)
let alive = true
let loadGeneration = 0
let saveGeneration = 0
let displayNameEditVersion = 0
let timezoneEditVersion = 0
let formUserId = auth.user?.id ?? null
let statsController: AbortController | null = null

const authContext = computed(() => auth.user && auth.accessToken
  ? JSON.stringify([auth.refreshEpoch, auth.user.id, auth.user.timezone])
  : null)

async function loadStats(): Promise<void> {
  const expectedAuthContext = authContext.value
  if (!expectedAuthContext) return
  const expectedGeneration = ++loadGeneration
  statsController?.abort(new DOMException('Profile stats refreshed', 'AbortError'))
  const requestController = new AbortController()
  statsController = requestController
  loadingStats.value = true
  statsError.value = null
  try {
    const result = await dashboardApi.loadStats(requestController.signal)
    if (!alive || expectedGeneration !== loadGeneration || authContext.value !== expectedAuthContext) return
    stats.value = result
  } catch (cause) {
    if (
      !alive
      || expectedGeneration !== loadGeneration
      || authContext.value !== expectedAuthContext
      || requestController.signal.aborted
    ) return
    statsError.value = cause instanceof Error && cause.message
      ? `Không thể tải thống kê. ${cause.message}`
      : 'Không thể tải thống kê.'
  } finally {
    if (alive && expectedGeneration === loadGeneration && authContext.value === expectedAuthContext) loadingStats.value = false
    if (statsController === requestController) statsController = null
  }
}

function editDisplayName(value: string): void {
  displayName.value = value
  displayNameDirty.value = true
  displayNameEditVersion += 1
  saveStatus.value = null
}

function editTimezone(value: string): void {
  timezone.value = value
  timezoneDirty.value = true
  timezoneEditVersion += 1
  saveStatus.value = null
}

async function save(): Promise<void> {
  if (saving.value) return
  const input: UpdateUserInput = {}
  if (displayNameDirty.value) input.displayName = displayName.value.trim()
  if (timezoneDirty.value) input.timezone = timezone.value.trim()
  if (Object.keys(input).length === 0) {
    saveStatus.value = 'Không có thay đổi cần lưu.'
    return
  }
  const expectedGeneration = ++saveGeneration
  const expectedUserId = auth.user?.id
  const expectedDisplayNameEditVersion = displayNameEditVersion
  const expectedTimezoneEditVersion = timezoneEditVersion
  saving.value = true
  saveStatus.value = null
  try {
    const updated = await auth.updateUser(input)
    const currentUser = auth.user
    if (
      !alive
      || expectedGeneration !== saveGeneration
      || !expectedUserId
      || updated.id !== expectedUserId
      || currentUser?.id !== expectedUserId
    ) return
    if (displayNameEditVersion === expectedDisplayNameEditVersion) {
      displayName.value = currentUser.displayName
      displayNameDirty.value = false
    }
    if (timezoneEditVersion === expectedTimezoneEditVersion) {
      timezone.value = currentUser.timezone
      timezoneDirty.value = false
    }
    saveStatus.value = displayNameDirty.value || timezoneDirty.value
      ? 'Đã lưu phiên bản trước. Bạn còn thay đổi chưa lưu.'
      : 'Đã lưu hồ sơ.'
  } catch (cause) {
    if (!alive || expectedGeneration !== saveGeneration) return
    saveStatus.value = cause instanceof Error && cause.message
      ? `Không thể lưu hồ sơ. ${cause.message}`
      : 'Không thể lưu hồ sơ.'
  } finally {
    if (alive && expectedGeneration === saveGeneration) saving.value = false
  }
}

async function logout(): Promise<void> {
  await auth.logout()
  await router.replace({ name: 'login' })
}

watch(() => auth.user, (currentUser) => {
  const currentUserId = currentUser?.id ?? null
  if (currentUserId !== formUserId) {
    formUserId = currentUserId
    displayNameDirty.value = false
    timezoneDirty.value = false
    displayName.value = currentUser?.displayName ?? ''
    timezone.value = currentUser?.timezone ?? ''
    return
  }
  if (!currentUser) return
  if (!displayNameDirty.value) displayName.value = currentUser.displayName
  if (!timezoneDirty.value) timezone.value = currentUser.timezone
}, { immediate: true })

watch(authContext, (context) => {
  loadGeneration += 1
  statsController?.abort(new DOMException('Authenticated profile context changed', 'AbortError'))
  statsController = null
  stats.value = null
  statsError.value = null
  loadingStats.value = Boolean(context)
  if (context) void loadStats()
}, { immediate: true })

onBeforeUnmount(() => {
  alive = false
  loadGeneration += 1
  saveGeneration += 1
  statsController?.abort(new DOMException('Profile unmounted', 'AbortError'))
})
</script>

<template>
  <section class="profile" aria-labelledby="profile-title">
    <header class="profile__header">
      <p class="profile__eyebrow">Tài khoản học tập</p>
      <h1 id="profile-title">Hồ sơ của bạn</h1>
      <p>{{ auth.user?.email }}</p>
    </header>

    <div class="profile__grid">
      <HCard class="profile__settings">
        <p class="profile__eyebrow">Thông tin cá nhân</p>
        <h2>Cài đặt hồ sơ</h2>
        <form @submit.prevent="save">
          <label for="profile-display-name">Tên hiển thị</label>
          <HInput
            id="profile-display-name"
            :model-value="displayName"
            autocomplete="name"
            required
            minlength="2"
            maxlength="50"
            @update:model-value="editDisplayName"
          />

          <label for="profile-timezone">Múi giờ IANA</label>
          <HInput
            id="profile-timezone"
            :model-value="timezone"
            autocomplete="off"
            required
            maxlength="100"
            @update:model-value="editTimezone"
          />
          <p class="profile__hint">Ví dụ: Asia/Bangkok hoặc Asia/Ho_Chi_Minh.</p>

          <div class="profile__actions">
            <HButton type="submit" :disabled="saving">
              {{ saving ? 'Đang lưu…' : 'Lưu thay đổi' }}
            </HButton>
            <HButton
              data-testid="profile-logout"
              type="button"
              variant="secondary"
              @click="logout"
            >
              Đăng xuất
            </HButton>
          </div>
          <p v-if="saveStatus" data-testid="profile-status" role="status" aria-live="polite">
            {{ saveStatus }}
          </p>
        </form>
      </HCard>

      <HCard class="profile__stats" aria-labelledby="profile-stats-title">
        <p class="profile__eyebrow">Bảy ngày gần đây</p>
        <h2 id="profile-stats-title">Nhịp học của bạn</h2>

        <p v-if="loadingStats" role="status">Đang tải thống kê…</p>
        <p v-else-if="statsError" role="alert">{{ statsError }}</p>
        <dl v-else-if="stats">
          <div data-testid="profile-streak">
            <dt>Chuỗi ngày học</dt>
            <dd>{{ stats.currentStreak }} ngày</dd>
          </div>
          <div data-testid="profile-minutes">
            <dt>Thời gian học</dt>
            <dd>{{ stats.studiedMinutesLastSevenDays }} phút</dd>
          </div>
          <div data-testid="profile-attempts">
            <dt>Lượt học</dt>
            <dd>{{ stats.attemptsLastSevenDays }}</dd>
          </div>
        </dl>
      </HCard>
    </div>
  </section>
</template>

<style scoped>
.profile { width: min(100%, 70rem); margin: 0 auto; }
.profile__header { margin-bottom: 1.5rem; }
.profile__header p:last-child { margin: .5rem 0 0; color: var(--hz-olive-dark); }
.profile__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1, h2 { margin: 0; font-family: var(--hz-font-heading); line-height: 1.08; }
h1 { font-size: clamp(2.2rem, 6vw, 4.5rem); }
h2 { font-size: clamp(1.35rem, 3vw, 2rem); }
.profile__grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(17rem, .75fr); gap: 1rem; align-items: start; }
form { display: grid; gap: .65rem; margin-top: 1.4rem; }
label { margin-top: .45rem; color: var(--hz-olive-dark); font-weight: 800; }
.profile__hint { margin: 0; color: var(--hz-olive-dark); font-size: .82rem; }
.profile__actions { display: flex; flex-wrap: wrap; gap: .65rem; margin-top: .8rem; }
.profile__stats dl { display: grid; gap: .75rem; margin: 1.4rem 0 0; }
.profile__stats dl > div { display: grid; grid-template-columns: 1fr auto; gap: .75rem; align-items: baseline; border-bottom: 1px solid rgb(32 30 29 / 12%); padding-bottom: .75rem; }
.profile__stats dt { color: var(--hz-olive-dark); font-weight: 700; }
.profile__stats dd { margin: 0; color: var(--hz-clay-dark); font-family: var(--hz-font-heading); font-size: 1.35rem; }
@media (max-width: 760px) {
  .profile__grid { grid-template-columns: 1fr; }
}
</style>
