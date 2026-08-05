<script setup lang="ts">
defineProps<{ modelValue?: string | number }>()
defineEmits<{ 'update:modelValue': [value: string] }>()
</script>

<template>
  <input
    class="h-input"
    :value="modelValue"
    @input="$emit('update:modelValue', ($event.target as HTMLInputElement).value)"
  >
</template>

<style scoped>
.h-input { width: 100%; border: 1px solid rgb(32 30 29 / 24%); border-radius: var(--hz-radius-sm); background: #fffaf2; color: var(--hz-ink); padding: .75rem .9rem; }
.h-input:focus { border-color: var(--hz-olive); }
</style>
