<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

type Track = { id: string; url: string }
type Player = {
  element: HTMLAudioElement
  onError: (event: Event) => void
  onEnded: (event: Event) => void
  onTimeUpdate: (event: Event) => void
}

const props = withDefaults(defineProps<{ audio?: Track[]; transcript?: string; segmentEnd?: number }>(), { audio: () => [] })
const emit = defineEmits<{ error: [message: string]; control: [state: 'play' | 'pause' | 'reset'] }>()
const players = new Map<string, Player>()
const playing = ref<Record<string, boolean>>({})
const pending = ref<Set<string>>(new Set())
const rate = ref<0.75 | 1>(1)
const transcriptOpen = ref(true)
const signature = computed(() => JSON.stringify([props.audio, props.segmentEnd]))
let audioGeneration = 0

const keyFor = (track: Track, index: number): string => `${index}\0${track.id}\0${track.url}`
const safeSource = (url: string): boolean => /^\/course-media\/[a-z0-9][a-z0-9/_-]*\.mp3$/.test(url)
const isPlaying = (track: Track, index: number): boolean => playing.value[keyFor(track, index)] === true
const isPending = (track: Track, index: number): boolean => pending.value.has(keyFor(track, index))
const controlLabel = (track: Track, index: number): string => {
  const action = isPlaying(track, index) ? 'Tạm dừng' : 'Phát'
  return props.audio.length === 1 ? `${action} âm thanh` : `${action} bản ghi âm ${index + 1}`
}
function setPlaying(key: string, value: boolean): void { playing.value = { ...playing.value, [key]: value } }
function setPending(key: string, value: boolean): void {
  const next = new Set(pending.value)
  if (value) next.add(key)
  else next.delete(key)
  pending.value = next
}
function stop(key: string): void {
  const player = players.get(key)
  if (player) {
    player.element.pause()
    player.element.currentTime = 0
  }
  setPlaying(key, false)
  emit('control', 'reset')
}
function ensure(track: Track, index: number): Player | null {
  const key = keyFor(track, index)
  const existing = players.get(key)
  if (existing) return existing
  if (!safeSource(track.url)) {
    emit('error', 'Không thể tải âm thanh.')
    return null
  }
  const element = new Audio(track.url)
  const current = (event: Event): boolean => players.get(key)?.element === event.currentTarget
  const onError = (event: Event): void => { if (current(event)) { setPlaying(key, false); setPending(key, false); emit('error', 'Không thể tải âm thanh.') } }
  const onEnded = (event: Event): void => { if (current(event)) setPlaying(key, false) }
  const onTimeUpdate = (event: Event): void => {
    if (current(event) && props.segmentEnd !== undefined && element.currentTime >= props.segmentEnd) stop(key)
  }
  const player = { element, onError, onEnded, onTimeUpdate }
  players.set(key, player)
  element.addEventListener('error', onError)
  element.addEventListener('ended', onEnded)
  element.addEventListener('timeupdate', onTimeUpdate)
  return player
}
async function toggle(track: Track, index: number): Promise<void> {
  const key = keyFor(track, index)
  if (isPending(track, index)) return
  const player = ensure(track, index)
  if (!player) return
  if (isPlaying(track, index)) {
    player.element.pause()
    setPlaying(key, false)
    emit('control', 'pause')
    return
  }
  player.element.playbackRate = rate.value
  const expectedGeneration = audioGeneration
  setPending(key, true)
  try {
    await player.element.play()
    if (players.get(key) !== player || expectedGeneration !== audioGeneration) return
    setPlaying(key, true)
    emit('control', 'play')
  } catch {
    if (players.get(key) !== player || expectedGeneration !== audioGeneration) return
    setPlaying(key, false)
    emit('error', 'Không thể phát âm thanh.')
  } finally {
    if (players.get(key) === player && expectedGeneration === audioGeneration) setPending(key, false)
  }
}
function dispose(): void {
  audioGeneration += 1
  for (const [key, player] of players) {
    player.element.pause()
    player.element.removeEventListener('error', player.onError)
    player.element.removeEventListener('ended', player.onEnded)
    player.element.removeEventListener('timeupdate', player.onTimeUpdate)
    setPlaying(key, false)
  }
  players.clear()
  pending.value = new Set()
}

watch(signature, dispose)
watch(rate, () => { for (const { element } of players.values()) element.playbackRate = rate.value })
onBeforeUnmount(dispose)
</script>

<template>
  <section v-if="audio.length" class="audio-player" aria-label="Trình phát âm thanh">
    <div v-for="(track, index) in audio" :key="keyFor(track, index)" class="audio-track" data-testid="audio-track">
      <span class="audio-track__label">Bản ghi âm {{ index + 1 }}</span>
      <button
        type="button"
        :aria-label="controlLabel(track, index)"
        :disabled="isPending(track, index)"
        @click="toggle(track, index)"
      >{{ isPlaying(track, index) ? 'Tạm dừng' : 'Phát âm thanh' }}</button>
    </div>
    <label>Tốc độ <select v-model="rate" aria-label="Tốc độ phát"><option :value="0.75">0.75×</option><option :value="1">1×</option></select></label>
    <button v-if="transcript" type="button" :aria-expanded="transcriptOpen" @click="transcriptOpen = !transcriptOpen">Bản chép lời</button>
    <p v-if="transcript && transcriptOpen" class="transcript">{{ transcript }}</p>
  </section>
</template>

<style scoped>
.audio-player{display:flex;flex-wrap:wrap;gap:.65rem;align-items:center;margin:1rem 0;padding:1rem;border-radius:var(--hz-radius-sm);background:var(--hz-paper)}
.audio-track{display:flex;gap:.5rem;align-items:center}.audio-track__label{font-weight:700}button,select{font:inherit}.transcript{width:100%;margin:0;color:var(--hz-olive-dark)}
</style>
