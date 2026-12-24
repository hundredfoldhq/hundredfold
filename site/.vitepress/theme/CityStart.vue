<script setup lang="ts">
import { ref } from 'vue'
import { COMMAND } from './city'

const state = ref<'idle' | 'copied' | 'failed'>('idle')
const text = ref<HTMLElement>()
let timer: ReturnType<typeof setTimeout> | undefined

async function copy() {
  try {
    await navigator.clipboard.writeText(COMMAND)
    state.value = 'copied'
  } catch {
    // No clipboard access: select the text so it can be copied by hand.
    if (text.value) getSelection()?.selectAllChildren(text.value)
    state.value = 'failed'
  }
  clearTimeout(timer)
  timer = setTimeout(() => (state.value = 'idle'), 4000)
}
</script>

<template>
  <div class="start">
    <p class="start-title">Ask your agent to install it and get it set up</p>
    <div class="start-field">
      <code ref="text" tabindex="0" aria-label="Message for your agent">{{ COMMAND }}</code>
      <button type="button" @click="copy">{{ state === 'copied' ? 'Copied' : 'Copy' }}</button>
    </div>
    <p class="start-note" aria-live="polite">
      {{ state === 'copied' ? 'Now paste it to the agent you already use.' : state === 'failed' ? 'Couldn’t copy. The message is selected, so copy it by hand.' : 'Your agent will ask before it starts Hundredfold.' }}
    </p>
  </div>
</template>
