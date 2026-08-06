<script setup lang="ts">
import HButton from '../../../components/ui/HButton.vue'

defineProps<{
  committed?: boolean
  disabled?: boolean
  final?: boolean
  latched?: boolean
  unavailable?: boolean
}>()

defineEmits<{
  hint: []
  next: []
  restart: []
  retry: []
  skip: []
}>()
</script>

<template>
  <div class="writing-toolbar" aria-label="Công cụ luyện viết">
    <template v-if="latched && !committed" />
    <template v-else-if="unavailable && !committed">
      <HButton data-testid="writing-retry-data" type="button" :disabled="disabled" @click="$emit('retry')">
        Thử tải lại
      </HButton>
      <HButton data-testid="writing-skip" type="button" variant="secondary" :disabled="disabled" @click="$emit('skip')">
        Bỏ qua
      </HButton>
    </template>
    <template v-else-if="!committed">
      <HButton data-testid="writing-hint" type="button" variant="secondary" :disabled="disabled" @click="$emit('hint')">
        Gợi ý nét
      </HButton>
      <HButton data-testid="writing-restart" type="button" variant="secondary" :disabled="disabled" @click="$emit('restart')">
        Viết lại chữ
      </HButton>
    </template>
    <HButton v-else data-testid="writing-next" type="button" :disabled="disabled" @click="$emit('next')">
      {{ final ? 'Xem tổng kết' : 'Chữ tiếp theo' }}
    </HButton>
  </div>
</template>

<style scoped>
.writing-toolbar { display: flex; flex-wrap: wrap; justify-content: center; gap: .65rem; }
</style>
