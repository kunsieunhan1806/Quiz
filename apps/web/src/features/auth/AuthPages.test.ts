import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import LoginPage from './LoginPage.vue'
import RegisterPage from './RegisterPage.vue'

const user = {
  id: '53e0f3ae-2fd6-4a80-b785-2d7795f58a7d',
  email: 'mai@example.com',
  displayName: 'Mai',
  timezone: 'Asia/Ho_Chi_Minh',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function mountPage(component: typeof LoginPage | typeof RegisterPage, route = '/login') {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/login', name: 'login', component: LoginPage },
    { path: '/register', name: 'register', component: RegisterPage },
    { path: '/app', name: 'dashboard', component: { template: '<div>Ứng dụng</div>' } },
  ] })
  return router.push(route).then(async () => {
    await router.isReady()
    return { router, wrapper: mount(component, { global: { plugins: [createPinia(), router] } }) }
  })
}

describe('authentication pages', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => vi.unstubAllGlobals())

  it('submits login credentials and restores a same-origin intended redirect', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ accessToken: 'access-token', user }))
    const { router, wrapper } = await mountPage(LoginPage, '/login?redirect=/app')

    await wrapper.get('input[type="email"]').setValue(user.email)
    await wrapper.get('input[type="password"]').setValue('correct-password')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/app')
    expect(fetch).toHaveBeenCalledWith('/api/v1/auth/login', expect.objectContaining({ method: 'POST', credentials: 'include' }))
  })

  it('renders Vietnamese credential errors and exposes native accessible labels', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password', details: null, requestId: 'request-1' },
    }, 401))
    const { wrapper } = await mountPage(LoginPage)

    await wrapper.get('input[type="email"]').setValue(user.email)
    await wrapper.get('input[type="password"]').setValue('wrong-password')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    expect(wrapper.get('label[for="login-email"]').text()).toBe('Email')
    expect(wrapper.get('input[type="email"]').attributes('autocomplete')).toBe('email')
    expect(wrapper.get('input[type="password"]').attributes('autocomplete')).toBe('current-password')
    expect(wrapper.get('[role="alert"]').text()).toContain('Email hoặc mật khẩu không đúng')
  })

  it('shows a Vietnamese conflict message and disables registration while it is pending', async () => {
    let resolveRequest: ((response: Response) => void) | undefined
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { resolveRequest = resolve }))
    const { wrapper } = await mountPage(RegisterPage, '/register')

    await wrapper.get('input[name="displayName"]').setValue('Mai')
    await wrapper.get('input[type="email"]').setValue(user.email)
    await wrapper.get('input[type="password"]').setValue('correct-password')
    await wrapper.get('form').trigger('submit.prevent')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()

    resolveRequest?.(jsonResponse({
      error: { code: 'EMAIL_TAKEN', message: 'Email is already registered', details: null, requestId: 'request-2' },
    }, 409))
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('Email này đã được đăng ký')
  })
})
