<script setup lang="ts">
import { computed, ref } from 'vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'

const props = defineProps<{
  bookId: number | null
  title: string | null
  hasCover: boolean
  coverVersion: string | null
}>()

const { coverUrl } = useCoverVersions()
const failed = ref(false)
const src = computed(() =>
  props.bookId !== null && props.hasCover && !failed.value ? coverUrl(props.bookId, 'thumbnail', props.coverVersion ?? undefined) : null,
)
const letter = computed(() => (props.title ?? '').trim().charAt(0).toUpperCase() || '?')

function handleError() {
  failed.value = true
}
</script>

<template>
  <img v-if="src" :src="src" alt="" loading="lazy" decoding="async" class="block object-cover" @error="handleError" />
  <span
    v-else
    aria-hidden="true"
    class="text-muted-foreground grid place-items-center bg-[linear-gradient(160deg,color-mix(in_oklab,var(--primary)_16%,var(--muted)),var(--muted))] font-semibold"
    >{{ letter }}</span
  >
</template>
