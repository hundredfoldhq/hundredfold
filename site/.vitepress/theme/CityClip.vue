<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { screenshot } from './city'

/** `split` shows the two halves of the clip separately, for narrow screens. */
const props = defineProps<{ split?: boolean }>()
const LABELS = {
  whole: 'A voice chat with an agent called Chef on the left. On the right, the Meal prep app updates as it answers.',
  chat: 'A voice chat with an agent called Chef.',
  app: 'The Meal prep app, updating while you talk.',
}
const parts = props.split ? (['chat', 'app'] as const) : (['whole'] as const)

const root = ref<HTMLElement>()
// The reader's choice. Scrolling the clip off screen rests it, but never undoes a pause.
const held = ref(false)
let onScreen = false
let seen: IntersectionObserver | undefined

const videos = () => [...(root.value?.querySelectorAll('video') ?? [])]

/** The first video keeps time, and the other half follows it. */
function keepTogether(slack = 0.15) {
  const [first, ...rest] = videos()
  for (const el of rest) {
    const apart = Math.abs(el.currentTime - first.currentTime)
    if (Math.min(apart, Math.abs((first.duration || Infinity) - apart)) > slack) el.currentTime = first.currentTime
  }
}

function update() {
  const all = videos()
  if (held.value || !onScreen) return all.forEach((el) => el.pause())
  keepTogether(0.02)
  for (const el of all) {
    el.play().catch((error: DOMException) => {
      if (error.name === 'NotAllowedError') held.value = true
    })
  }
}

/** If the first half stops to load, the other half waits for it. */
function wait() {
  videos().slice(1).forEach((el) => el.pause())
}

// "Pause the city" pauses the clip too. Playing the city again leaves a clip the reader had paused alone.
let heldBefore = false
const resting = inject<Ref<boolean> | undefined>('resting', undefined)

function toggle() {
  held.value = !held.value
  // A choice made while the city is paused is kept when it plays again.
  heldBefore = held.value
  update()
}

if (resting) {
  watch(resting, (now) => {
    if (now) heldBefore = held.value
    held.value = now || heldBefore
    update()
  })
}

// The clip is a decoration on top of its still: it plays only while on screen,
// and starts by itself only for people who have not asked for less motion.
onMounted(() => {
  held.value = matchMedia('(prefers-reduced-motion: reduce)').matches
  seen = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting
    update()
  }, { threshold: 0.15 })
  if (root.value) seen.observe(root.value)
})
onBeforeUnmount(() => seen?.disconnect())
</script>

<template>
  <div ref="root" class="clip" :class="{ split: props.split }">
    <div v-for="(part, i) in parts" :key="part" class="clip-part" :class="`clip-${part}`">
      <video
        :poster="screenshot('headline-close-light.webp')"
        :aria-label="LABELS[part]"
        muted
        loop
        playsinline
        preload="metadata"
        width="2240"
        height="1400"
        v-on="i === 0 && props.split ? { timeupdate: () => keepTogether(), waiting: wait, playing: update } : {}"
      >
        <source :src="screenshot('headline-close-light.webm')" type="video/webm" />
      </video>
    </div>
    <button type="button" class="clip-toggle" @click="toggle">{{ held ? 'Play' : 'Pause' }}</button>
  </div>
</template>
