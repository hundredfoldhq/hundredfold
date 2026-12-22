<script setup lang="ts">
import { withBase } from 'vitepress'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { lights, painting, screenshot, type Box, type Floor } from './city'

const props = defineProps<{ id: string; height: number; floor?: Floor; eager?: boolean }>()

const at = ([x, y, w, h]: Box) => ({ '--x': x, '--y': y, '--w': w, '--h': h })
// Only the floors on screen move.
const root = ref<HTMLElement>()
const near = ref(false)
let seen: IntersectionObserver | undefined
onMounted(() => {
  seen = new IntersectionObserver(([entry]) => (near.value = entry.isIntersecting))
  if (root.value) seen.observe(root.value)
})
onBeforeUnmount(() => seen?.disconnect())

/** Scale and shift the picture so the chosen part fills the window. */
const cropped = ({ crop, phone }: Floor['shot']) => ({ '--cx': crop[0], '--cy': crop[1], '--cw': crop[2], '--px': phone[0], '--py': phone[1], '--pw': phone[2] })
</script>

<template>
  <section :id="props.id" ref="root" class="floor" :class="[`floor-${props.id}`, { near }]" :style="{ '--floor': props.height }" :aria-labelledby="`${props.id}-title`">
    <picture class="painting">
      <source v-if="painting(props.id, 'phone')" media="(max-width: 1099px)" :srcset="painting(props.id, 'phone')" />
      <img
        :src="painting(props.id, 1440)"
        :srcset="`${painting(props.id, 1440)} 1440w, ${painting(props.id, 2160)} 2160w`"
        sizes="100vw"
        :loading="props.eager ? 'eager' : 'lazy'"
        :fetchpriority="props.eager ? 'high' : undefined"
        decoding="async"
        alt=""
      />
    </picture>
    <span v-for="(l, i) in lights[props.id]" :key="i" class="at pulse" :class="l.glow ? 'glow' : 'tube'" :style="{ ...at(l.box), '--c': l.glow, '--t': `${l.seconds}s`, '--d': `${-1.7 * i}s` }" aria-hidden="true" />
    <template v-if="props.floor">
      <div class="at wall" :style="at(props.floor.wall)">
        <h2 :id="`${props.id}-title`">{{ props.floor.title }}</h2>
        <p>{{ props.floor.body }}</p>
        <slot name="wall" />
        <p class="links"><a v-for="[text, page] in props.floor.links" :key="page" :href="withBase(page)">{{ text }}</a></p>
      </div>
      <a class="at window" :style="at(props.floor.shot.box)" :href="screenshot(props.floor.shot.file)" target="_blank" rel="noopener">
        <img :src="screenshot(props.floor.shot.file)" :alt="`${props.floor.shot.alt} Opens the full picture.`" :style="cropped(props.floor.shot)" loading="lazy" decoding="async" width="2880" height="1800" />
      </a>
    </template>
    <slot />
  </section>
</template>
