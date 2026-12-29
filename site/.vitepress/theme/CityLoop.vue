<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

/** Part of a painted floor that moves. It lies exactly over the painting, is fetched as it comes near, and plays only on screen. */
const props = defineProps<{ src: string }>()
const resting = inject<Ref<boolean>>('resting', ref(false))
const video = ref<HTMLVideoElement>()
const clip = ref<string>()
const moving = ref(false)
let onScreen = false
let near: IntersectionObserver | undefined
let seen: IntersectionObserver | undefined

function update() {
  const el = video.value
  if (!el || !clip.value) return
  // If the browser refuses to play it, the painting underneath stays.
  if (onScreen && !resting.value) el.play().catch(() => {})
  else el.pause()
}
function fetchNear(entry: IntersectionObserverEntry) {
  if (entry.isIntersecting && !resting.value) clip.value = props.src
}

onMounted(() => {
  near = new IntersectionObserver(([entry]) => fetchNear(entry), { rootMargin: '700px 0px' })
  seen = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting
    fetchNear(entry)
    update()
  })
  if (!video.value) return
  near.observe(video.value)
  seen.observe(video.value)
})
onBeforeUnmount(() => {
  near?.disconnect()
  seen?.disconnect()
})
watch(resting, (now) => {
  if (!now && onScreen) clip.value = props.src
  update()
})
watch(clip, update, { flush: 'post' })
</script>

<template>
  <video ref="video" class="loop" :class="{ moving }" :src="clip" muted loop playsinline disablepictureinpicture preload="auto" tabindex="-1" aria-hidden="true" @playing="moving = true" @canplay="update" />
</template>
