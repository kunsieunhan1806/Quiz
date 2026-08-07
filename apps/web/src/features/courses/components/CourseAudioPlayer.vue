<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
const props = withDefaults(defineProps<{ audio?: Array<{ id: string; url: string }>; transcript?: string; segmentEnd?: number }>(), { audio: () => [] })
const emit = defineEmits<{ error: [message: string]; control: [state: 'play' | 'pause' | 'reset'] }>()
const audioElement = ref<HTMLAudioElement | null>(null)
const playing = ref(false)
const rate = ref<0.75 | 1>(1)
const transcriptOpen = ref(true)
const source = computed(() => props.audio[0]?.url ?? '')
let audioGeneration = 0
const current = (event: Event): HTMLAudioElement | null => event.currentTarget === audioElement.value ? audioElement.value : null
const onError = (event: Event): void => { if (!current(event)) return; playing.value = false; emit('error', 'Không thể tải âm thanh.') }
const onEnded = (event: Event): void => { if (current(event)) playing.value = false }
const onTimeUpdate = (event: Event): void => { const value = current(event); if (value && props.segmentEnd !== undefined && value.currentTime >= props.segmentEnd) stop() }
function dispose(): void { audioGeneration += 1; if (!audioElement.value) return; audioElement.value.pause(); audioElement.value.removeEventListener('error', onError); audioElement.value.removeEventListener('ended', onEnded); audioElement.value.removeEventListener('timeupdate', onTimeUpdate); audioElement.value = null; playing.value = false }
function stop(): void { if (audioElement.value) { audioElement.value.pause(); audioElement.value.currentTime = 0 }; playing.value = false; emit('control', 'reset') }
function ensure(): HTMLAudioElement | null {
  if (!source.value) return null
  if (!audioElement.value) {
    const value = new Audio(source.value); audioElement.value = value
    value.addEventListener('error', onError)
    value.addEventListener('ended', onEnded)
    value.addEventListener('timeupdate', onTimeUpdate)
  }
  return audioElement.value
}
async function toggle(): Promise<void> { const value = ensure(); if (!value) return; if (playing.value) { value.pause(); playing.value = false; emit('control', 'pause'); return }; value.playbackRate = rate.value; const expectedGeneration = audioGeneration; try { await value.play(); if (audioElement.value !== value || expectedGeneration !== audioGeneration) return; playing.value = true; emit('control', 'play') } catch { if (audioElement.value !== value || expectedGeneration !== audioGeneration) return; playing.value = false; emit('error', 'Không thể phát âm thanh.') } }
watch([source, () => props.segmentEnd], () => { stop(); dispose() })
watch(rate, () => { if (audioElement.value) audioElement.value.playbackRate = rate.value })
onBeforeUnmount(() => { stop(); dispose() })
</script>
<template>
  <section v-if="source" class="audio-player" aria-label="Trình phát âm thanh">
    <button type="button" @click="toggle">{{ playing ? 'Tạm dừng' : 'Phát âm thanh' }}</button>
    <label>Tốc độ <select v-model="rate" aria-label="Tốc độ phát"><option :value="0.75">0.75×</option><option :value="1">1×</option></select></label>
    <button v-if="transcript" type="button" :aria-expanded="transcriptOpen" @click="transcriptOpen = !transcriptOpen">Bản chép lời</button>
    <p v-if="transcript && transcriptOpen" class="transcript">{{ transcript }}</p>
  </section>
</template>
<style scoped>.audio-player{display:flex;flex-wrap:wrap;gap:.65rem;align-items:center;margin:1rem 0;padding:1rem;border-radius:var(--hz-radius-sm);background:var(--hz-paper)}button,select{font:inherit}.transcript{width:100%;margin:0;color:var(--hz-olive-dark)}</style>
