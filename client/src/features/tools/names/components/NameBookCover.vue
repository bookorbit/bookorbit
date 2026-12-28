<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { NameBook } from '@bookorbit/types'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'

const props = withDefaults(defineProps<{ book: NameBook; width?: number }>(), { width: 28 })

const { coverUrl } = useCoverVersions()

const missing = ref(false)
const src = computed(() => coverUrl(props.book.id, 'thumbnail', props.book.coverVersion))

watch(src, () => {
  missing.value = false
})

function handleError() {
  missing.value = true
}
</script>

<template>
  <div class="relative h-[42px] shrink-0 overflow-hidden rounded-[3px] bg-muted" :style="{ width: `${width}px` }" aria-hidden="true">
    <BookCoverPlaceholder v-if="missing" title="" :seed="String(book.id)" class="absolute inset-0" />
    <img v-else :src="src" alt="" loading="lazy" class="size-full object-cover" @error="handleError" />
  </div>
</template>
