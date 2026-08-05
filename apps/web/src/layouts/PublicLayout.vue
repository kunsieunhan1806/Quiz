<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router'
</script>

<template>
  <div class="public-layout">
    <header class="site-header">
      <RouterLink class="brand" :to="{ name: 'landing' }">Hanzi</RouterLink>
      <nav aria-label="Điều hướng chính">
        <RouterLink :to="{ name: 'landing', hash: '#lo-trinh' }">Lộ trình</RouterLink>
        <RouterLink :to="{ name: 'landing', hash: '#tinh-nang' }">Tính năng</RouterLink>
      </nav>
      <div class="header-actions">
        <RouterLink class="login-link" :to="{ name: 'login' }">Đăng nhập</RouterLink>
        <RouterLink class="register-link" :to="{ name: 'register' }">Bắt đầu học</RouterLink>
      </div>
    </header>
    <RouterView />
  </div>
</template>

<style scoped>
.public-layout { min-height: 100vh; }
.site-header { display: flex; align-items: center; gap: 2rem; border-bottom: 1px solid rgb(32 30 29 / 16%); padding: 1.2rem clamp(1.25rem, 5vw, 3rem); }
.brand { margin-right: auto; color: var(--hz-ink); font-family: var(--hz-font-heading); font-size: 1.35rem; text-decoration: none; }
nav, .header-actions { display: flex; align-items: center; gap: 1.25rem; }
nav a, .login-link { font-size: .9rem; text-decoration: none; }
.login-link { color: var(--hz-clay-dark); font-family: var(--hz-font-heading); }
.register-link { border-radius: 999px; background: var(--hz-clay); color: var(--hz-ink); font-family: var(--hz-font-heading); font-size: .84rem; padding: .65rem 1rem; text-decoration: none; }
@media (max-width: 680px) { .site-header { flex-wrap: wrap; gap: 1rem; } nav { order: 3; width: 100%; } .header-actions { margin-left: auto; gap: .75rem; } }
</style>
