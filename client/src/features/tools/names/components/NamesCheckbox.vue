<script setup lang="ts">
import { nextTick, ref } from 'vue'

const props = defineProps<{ checked: boolean; label: string; mixed?: boolean }>()
const emit = defineEmits<{ toggle: [] }>()

const box = ref<HTMLInputElement | null>(null)

/** The browser ticks the box by itself. When the page decides otherwise, the box follows the page. */
async function handleChange() {
  emit('toggle')
  await nextTick()
  if (!box.value) return
  box.value.checked = props.checked
  box.value.indeterminate = props.mixed
}
</script>

<template>
  <input
    ref="box"
    type="checkbox"
    class="size-4 shrink-0 rounded-xs align-middle accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :checked="checked"
    :indeterminate="mixed"
    :aria-label="label"
    @change="handleChange"
  />
</template>
