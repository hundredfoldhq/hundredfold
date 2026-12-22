<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { screenshot } from './city'

const props = defineProps<{ part?: 'chat' | 'app' }>()
const video = ref<HTMLVideoElement>()
const moving = ref(false)
let seen: IntersectionObserver | undefined

// The clip is a decoration on top of its still: it plays only while on screen,
// and never for people who asked for less motion.
onMounted(() => {
  const el = video.value
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  seen = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) el.play().then(() => (moving.value = true), () => (moving.value = false))
    else el.pause()
  }, { threshold: 0.15 })
  seen.observe(el)
})
onBeforeUnmount(() => seen?.disconnect())

function toggle() {
  const el = video.value
  if (!el) return
  if (el.paused) el.play().then(() => (moving.value = true), () => {})
  else {
    el.pause()
    moving.value = false
  }
}
</script>

<template>
  <div class="clip" :class="props.part && `clip-${props.part}`">
    <video
      ref="video"
      :poster="screenshot('headline-close-light.webp')"
      :aria-label="props.part === 'app' ? 'The Meal prep app, updating while you talk.' : props.part === 'chat' ? 'A voice chat with an agent called Chef.' : 'A voice chat with an agent called Chef on the left. On the right, the Meal prep app updates as it answers.'"
      muted
      loop
      playsinline
      preload="metadata"
      width="2240"
      height="1400"
    >
      <source :src="screenshot('headline-close-light.webm')" type="video/webm" />
    </video>
    <button type="button" class="clip-toggle" @click="toggle">{{ moving ? 'Pause' : 'Play' }}</button>
  </div>
</template>
