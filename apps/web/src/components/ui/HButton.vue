<script setup lang="ts">
withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
}>(), {
  variant: 'primary',
  size: 'md',
  disabled: false,
})
</script>

<template>
  <button
    class="h-button"
    :class="[`h-button--${variant}`, `h-button--${size}`]"
    :disabled="disabled"
  >
    <slot />
  </button>
</template>

<style scoped>
.h-button { border: 1px solid transparent; border-radius: 999px; cursor: pointer; font-family: var(--hz-font-heading); line-height: 1; transition: background-color .2s, border-color .2s, color .2s, transform .2s; }
.h-button:hover:not(:disabled) { transform: translateY(-1px); }
.h-button:disabled { cursor: not-allowed; opacity: .55; }
.h-button--sm { padding: .55rem .85rem; font-size: .78rem; }
.h-button--md { padding: .78rem 1.3rem; font-size: .9rem; }
.h-button--lg { padding: 1rem 1.6rem; font-size: 1rem; }
.h-button--primary { background: var(--hz-clay); color: var(--hz-ink); }
.h-button--primary:hover:not(:disabled) { background: var(--hz-clay-dark); color: var(--hz-paper); }
.h-button--secondary { border-color: rgb(32 30 29 / 22%); background: transparent; color: var(--hz-ink); }
.h-button--secondary:hover:not(:disabled), .h-button--ghost:hover:not(:disabled) { background: rgb(32 30 29 / 8%); }
.h-button--ghost { background: transparent; color: var(--hz-clay-dark); }
.h-button--danger { background: #a84c3c; color: #fff; }
</style>
