<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { authConstraints } from '@hanzi/shared'
import HButton from '../../components/ui/HButton.vue'
import HCard from '../../components/ui/HCard.vue'
import { useAuthStore } from './auth.store'
import { AuthApiError } from './auth.types'
import { sanitizeRedirect } from './redirect'
import { validationFeedback } from './validation'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const displayName = ref('')
const email = ref('')
const password = ref('')
const isSubmitting = ref(false)
const errorMessage = ref('')
const fieldErrors = ref<{ displayName?: string; email?: string; password?: string }>({})

function errorCopy(error: unknown): string {
  if (error instanceof AuthApiError && error.status === 400) return 'Vui lòng kiểm tra lại thông tin đã nhập.'
  if (error instanceof AuthApiError && error.status === 409) return 'Email này đã được đăng ký.'
  return 'Không thể tạo tài khoản lúc này. Vui lòng thử lại.'
}

async function submit(): Promise<void> {
  if (isSubmitting.value) return
  isSubmitting.value = true
  errorMessage.value = ''
  fieldErrors.value = {}
  try {
    await auth.register({ displayName: displayName.value, email: email.value, password: password.value })
    await router.replace(sanitizeRedirect(route.query.redirect))
  } catch (error) {
    const validation = validationFeedback(error, ['displayName', 'email', 'password'])
    if (validation) {
      fieldErrors.value = validation.fieldErrors
      errorMessage.value = validation.summary
    } else errorMessage.value = errorCopy(error)
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <section class="auth-page" aria-labelledby="register-title">
    <HCard class="auth-card">
      <h1 id="register-title">Tạo tài khoản</h1>
      <p>Bắt đầu ghi nhớ chữ Hán theo nhịp học của riêng bạn.</p>
      <form :aria-busy="isSubmitting" @submit.prevent="submit">
        <label for="register-display-name">Tên hiển thị</label>
        <input id="register-display-name" v-model="displayName" name="displayName" autocomplete="name" required :minlength="authConstraints.displayNameMinLength" :maxlength="authConstraints.displayNameMaxLength" :aria-invalid="fieldErrors.displayName ? 'true' : undefined" :aria-describedby="fieldErrors.displayName ? 'register-display-name-error' : undefined">
        <p v-if="fieldErrors.displayName" id="register-display-name-error" class="field-error">{{ fieldErrors.displayName }}</p>
        <label for="register-email">Email</label>
        <input id="register-email" v-model="email" type="email" autocomplete="email" required :maxlength="authConstraints.emailMaxLength" :aria-invalid="fieldErrors.email ? 'true' : undefined" :aria-describedby="fieldErrors.email ? 'register-email-error' : undefined">
        <p v-if="fieldErrors.email" id="register-email-error" class="field-error">{{ fieldErrors.email }}</p>
        <label for="register-password">Mật khẩu</label>
        <input id="register-password" v-model="password" type="password" autocomplete="new-password" required :minlength="authConstraints.passwordMinLength" :maxlength="authConstraints.passwordMaxLength" :aria-invalid="fieldErrors.password ? 'true' : undefined" :aria-describedby="fieldErrors.password ? 'register-password-error' : undefined">
        <p v-if="fieldErrors.password" id="register-password-error" class="field-error">{{ fieldErrors.password }}</p>
        <p v-if="errorMessage" class="form-error" role="alert">{{ errorMessage }}</p>
        <HButton type="submit" :disabled="isSubmitting">{{ isSubmitting ? 'Đang tạo tài khoản…' : 'Tạo tài khoản' }}</HButton>
      </form>
      <p class="auth-switch">Đã có tài khoản? <RouterLink :to="{ name: 'login' }">Đăng nhập</RouterLink></p>
    </HCard>
  </section>
</template>

<style scoped>
.auth-page { display: grid; min-height: calc(100vh - 5rem); place-items: center; padding: 2rem 1.25rem; }
.auth-card { width: min(100%, 30rem); padding: clamp(1.5rem, 5vw, 2.5rem); }
h1 { font-family: var(--hz-font-heading); font-size: clamp(2rem, 5vw, 3rem); margin: 0; }
form { display: grid; gap: .6rem; margin-top: 1.75rem; }
label { font-weight: 700; margin-top: .45rem; }
input { border: 1px solid rgb(32 30 29 / 24%); border-radius: var(--hz-radius-sm); background: #fffaf2; padding: .75rem .9rem; }
button { justify-self: start; margin-top: .8rem; }
.form-error, .field-error { color: #8d261e; font-weight: 700; margin: .35rem 0 0; }
.auth-switch { margin-top: 1.5rem; }
.auth-switch a { color: var(--hz-clay-dark); font-weight: 700; }
</style>
