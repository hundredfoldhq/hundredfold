<script setup lang="ts">
import { sprites, type Walker } from './city'

/** Robots strolling along a ledge. Each one crosses, waits off screen, then comes back round. */
const props = defineProps<{ walkers: readonly Walker[] }>()
const style = (w: Walker) => ({
  '--y': w.y,
  '--s': w.size,
  '--from': w.from,
  '--to': w.to,
  // One step cycle covers 0.52 of a robot's height, so feet do not slide.
  '--steps': `${1.15 / (w.pace ?? 1)}s`,
  '--walk': `${(Math.abs(w.to - w.from) / (w.size * 0.52)) * (1.15 / (w.pace ?? 1))}s`,
  '--wait': `${-(w.start ?? 0)}s`,
  '--face': w.to < w.from ? -1 : 1,
  '--ratio': sprites[w.robot].ratio,
})
</script>

<template>
  <span v-for="(w, i) in props.walkers" :key="i" class="walker" :style="style(w)" aria-hidden="true"
    ><span class="walker-turn"><i class="walker-strip" :style="{ backgroundImage: `url(${sprites[w.robot].src})` }" /></span
  ></span>
</template>
