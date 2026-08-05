<template>
  <main class="not-found">
    <p>404</p>
    <h1>Không tìm thấy trang này</h1>
    <RouterLink :to="{ name: 'landing' }">Về trang chủ</RouterLink>
  </main>
</template>

<style scoped>
.not-found { display: grid; min-height: 70vh; place-content: center; gap: 1rem; text-align: center; }.not-found p, h1 { margin: 0; }.not-found p, h1 { font-family: var(--hz-font-heading); }.not-found p { color: var(--hz-clay); font-size: 3rem; }.not-found a { color: var(--hz-clay-dark); font-weight: 700; }
</style>
