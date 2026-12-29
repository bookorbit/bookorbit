<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Newspaper } from '@lucide/vue'
import type { IssueDateRow } from '@bookorbit/types'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'

const props = defineProps<{ row: Pick<IssueDateRow, 'bookId' | 'hasCover' | 'coverVersion'> }>()

const { coverUrl } = useCoverVersions()
const failed = ref(false)
const src = computed(() =>
  props.row.hasCover && !failed.value ? coverUrl(props.row.bookId, 'thumbnail', props.row.coverVersion ?? undefined) : null,
)

watch(
  () => props.row.bookId,
  () => {
    failed.value = false
  },
)

function handleError() {
  failed.value = true
}
</script>

<template>
  <img v-if="src" :src="src" alt="" loading="lazy" decoding="async" class="shrink-0 object-cover" @error="handleError" />
  <span v-else aria-hidden="true" class="grid shrink-0 place-items-center bg-surface-4 text-muted-foreground"><Newspaper :size="13" /></span>
</template>
