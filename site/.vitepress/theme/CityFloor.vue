<script setup lang="ts">
import { withBase } from 'vitepress'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import CityLoop from './CityLoop.vue'
import { loop, loops, painting, picture, screenshot, strips, tubes, type Box, type Floor } from './city'

const props = defineProps<{ id: string; height: number; floor?: Floor; label?: string }>()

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
const cropped = ({ crop, tablet, phone }: Floor['shot']) => ({
  '--cx': crop[0], '--cy': crop[1], '--cw': crop[2],
  '--tx': tablet[0], '--ty': tablet[1], '--tw': tablet[2], '--ts': tablet[3],
  '--px': phone[0], '--py': phone[1], '--pw': phone[2], '--ps': phone[3],
})

/** A phone shows its own picture, so that is the one to open. */
function openShown(event: MouseEvent) {
  const link = event.currentTarget as HTMLAnchorElement
  const shown = link.querySelector('img')?.currentSrc
  if (shown) link.href = shown
}
</script>

<template>
  <section :id="props.id" ref="root" class="floor" :class="[`floor-${props.id}`, { near }]" :style="{ '--floor': props.height }" :aria-labelledby="props.label ?? `${props.id}-title`">
    <div class="painting">
    <picture>
      <source v-if="painting(props.id, 'phone')" media="(max-width: 1099px)" :srcset="painting(props.id, 'phone')" :width="strips[props.id][0]" :height="strips[props.id][1]" />
      <img
        :src="painting(props.id, 1440)"
        :srcset="`${painting(props.id, 1440)} 1440w, ${painting(props.id, 2160)} 2160w`"
        sizes="100vw"
        width="1440"
        :height="props.height"
        loading="lazy"
        decoding="async"
        alt=""
      />
    </picture>
    <CityLoop v-if="loop(`${props.id}-phone`)" class="phone-loop" :src="loop(`${props.id}-phone`)" />
    </div>
    <CityLoop v-for="l in loops[props.id]" :key="l.name" class="at" :src="loop(l.name)" :style="at(l.box)" />
    <span v-for="(box, i) in tubes[props.id]" :key="`t${i}`" class="at tube" :style="at(box)" aria-hidden="true"><i :style="{ backgroundImage: `url(${picture('parcel')})` }" /></span>
    <template v-if="props.floor">
      <div class="at wall" :style="at(props.floor.wall)">
        <h2 :id="`${props.id}-title`">{{ props.floor.title }}</h2>
        <p>{{ props.floor.body }}</p>
        <slot name="wall" />
        <p class="links"><a v-for="[text, page] in props.floor.links" :key="page" :href="withBase(page)">{{ text }}</a></p>
      </div>
      <a class="at window" :style="{ ...at(props.floor.shot.box), ...cropped(props.floor.shot) }" :href="screenshot(props.floor.shot.file)" target="_blank" rel="noopener" @click="openShown">
        <picture class="glass">
          <source v-if="props.floor.shot.phoneFile" media="(max-width: 599px)" :srcset="screenshot(props.floor.shot.phoneFile)" width="780" height="1688" />
          <img :src="screenshot(props.floor.shot.file)" :alt="`${props.floor.shot.alt} Opens the full picture.`" loading="lazy" decoding="async" width="2880" height="1800" />
        </picture>
      </a>
    </template>
    <slot />
  </section>
</template>
