<script setup lang="ts">
import { ref } from 'vue'
import type { MetadataProviderKey } from '@bookorbit/types'
import { providerIconPathSafe } from '@/features/book/lib/provider-icons'

/** The sites a search result came from, as their icons alone. A site without one is left to the words beside it. */
const props = defineProps<{
  providers: readonly MetadataProviderKey[]
  /** Names each icon for a screen reader. Left out where the words beside them already do. */
  label?: (provider: MetadataProviderKey) => string
}>()

const broken = ref(new Set<MetadataProviderKey>())

/** Drawn for a light page, so its black letter needs one behind it to be seen in a dark theme. */
const NEEDS_LIGHT: ReadonlySet<string> = new Set(['amazon'])

function icon(provider: MetadataProviderKey): string | undefined {
  return broken.value.has(provider) ? undefined : (providerIconPathSafe(provider) ?? undefined)
}

function handleError(provider: MetadataProviderKey) {
  broken.value = new Set([...broken.value, provider])
}
</script>

<template>
  <template v-for="provider in props.providers" :key="provider">
    <img
      v-if="icon(provider)"
      :src="icon(provider)"
      :alt="label?.(provider) ?? ''"
      :title="label?.(provider)"
      class="size-3.5 shrink-0 rounded-[2px] object-contain"
      :class="NEEDS_LIGHT.has(provider) && 'dark:bg-foreground dark:p-[1.5px]'"
      @error="handleError(provider)"
    />
  </template>
</template>
