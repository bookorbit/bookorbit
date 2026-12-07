<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue'
import { useHoverTip } from '../composables/useHoverTip'

const { state } = useHoverTip()
const el = ref<HTMLElement | null>(null)
const width = ref(0)

watch(
  () => state.content,
  async () => {
    await nextTick()
    width.value = el.value?.offsetWidth ?? 0
  },
)

const style = computed(() => {
  const flip = state.x + 14 + width.value > window.innerWidth
  return { left: `${flip ? state.x - width.value - 14 : state.x + 14}px`, top: `${state.y + 14}px` }
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="state.content"
      ref="el"
      class="bg-popover text-popover-foreground pointer-events-none fixed z-[80] max-w-[260px] rounded-lg border px-2.5 py-2 text-xs leading-[17px] shadow-[var(--elevation-md,0_8px_24px_rgb(0_0_0/.25))]"
      :style="style"
      aria-hidden="true"
    >
      <b class="font-semibold">{{ state.content.title }}</b>
      <div v-for="(line, index) in state.content.lines" :key="index" :class="line.muted && 'text-muted-foreground'">
        <i v-if="line.swatch" class="me-1.5 inline-block size-2.5 rounded-[3px] align-[-1px]" :style="{ background: line.swatch }" />
        <b v-if="line.bold" class="font-semibold">{{ line.text }}</b>
        <template v-else>{{ line.text }}</template>
        <span v-if="line.detail" class="text-muted-foreground"> {{ line.detail }}</span>
      </div>
    </div>
  </Teleport>
</template>
