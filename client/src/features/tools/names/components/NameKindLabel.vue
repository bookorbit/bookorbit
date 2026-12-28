<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { EntityType } from '@bookorbit/types'
import { SECTION_ICONS } from '../lib/kinds'

defineProps<{ kind: EntityType }>()

const { t } = useI18n()
</script>

<template>
  <span class="inline-flex items-center gap-2 text-foreground">
    <component :is="SECTION_ICONS[kind]" :size="14" class="shrink-0 text-muted-foreground" aria-hidden="true" />
    {{ t(`tools.names.kind.${kind}`) }}
  </span>
</template>
