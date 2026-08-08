<script setup lang="ts">
</script>

<template>
  <section class="h-card">
    <slot />
  </section>
</template>

<style scoped>
.h-card { border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 1.5rem; }
</style>
