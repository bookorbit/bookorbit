<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useDatabaseCollationWarning } from '@/composables/useDatabaseCollationWarning'

const { t } = useI18n()
const mismatch = useDatabaseCollationWarning()
</script>

<template>
  <div
    v-if="mismatch"
    role="alert"
    class="relative ms-(--shell-content-gutter) me-(--shell-gap) mt-(--shell-gap) flex max-h-[30svh] shrink-0 items-start gap-2 overflow-y-auto rounded-lg border border-destructive/50 bg-card px-3 py-2 text-sm text-foreground"
  >
    <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <p class="min-w-0 wrap-anywhere">
      {{ t('components.databaseCollation.warning') }}
      <a
        class="font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
        href="https://github.com/bookorbit/bookorbit/blob/main/docs/POSTGRES_COLLATION.md"
        target="_blank"
        rel="noopener noreferrer"
        >{{ t('components.databaseCollation.guide') }}</a
      >
    </p>
  </div>
</template>
