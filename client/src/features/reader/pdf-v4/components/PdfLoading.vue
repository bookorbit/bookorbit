<script setup lang="ts">
import { ArrowLeft, LoaderCircle } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'

const { t } = useI18n()
const router = useRouter()

function handleBack() {
  router.back()
}
</script>

<template>
  <div class="fixed inset-0 z-[60] flex items-center justify-center bg-background text-foreground">
    <button class="viewer-btn absolute start-3 top-1.5" :aria-label="t('reader.header.goBack')" @click="handleBack">
      <ArrowLeft :size="18" />
    </button>
    <div class="flex flex-col items-center gap-3 text-muted-foreground" role="status">
      <LoaderCircle :size="28" class="text-primary motion-safe:animate-spin" aria-hidden="true" />
      <span class="text-sm">{{ t('reader.pdf.loading') }}</span>
    </div>
  </div>
</template>
