<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X, RefreshCw } from '@lucide/vue'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { toast } from 'vue-sonner'
import { Permission } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import { useAuthorEnrichmentActions } from '@/features/settings/composables/useAuthorEnrichmentActions'
import { useAuthorEnrichmentReport } from '../composables/useAuthorEnrichmentReport'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const { hasPermission } = usePermissions()
const { retryFailed } = useAuthorEnrichmentActions()
const { data, loading, loadFailed, page, pageCount, reload, previousPage, nextPage } = useAuthorEnrichmentReport()
const retrying = ref(false)

function handleOpenChange(open: boolean) {
  if (!open) emit('close')
}

watch(() => hasPermission(Permission.ManageMetadataConfig), handleOpenChange)

async function handleRetryAll() {
  if (retrying.value) return
  retrying.value = true
  try {
    await retryFailed()
    toast.success(t('bookMetadataFetch.toast.failedItemsRequeued'))
    emit('close')
  } catch {
    toast.error(t('bookMetadataFetch.toast.failedToRetry'))
  } finally {
    retrying.value = false
  }
}
</script>

<template>
  <DialogRoot open @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed inset-0 z-[70] m-auto flex h-fit max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl flex-col rounded-lg border border-border bg-background shadow-xl"
      >
        <div class="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <DialogTitle class="text-sm font-semibold">{{ t('bookMetadataFetch.report.authorTitle') }}</DialogTitle>
            <DialogDescription class="mt-1 text-xs text-muted-foreground">{{ t('bookMetadataFetch.report.authorScope') }}</DialogDescription>
          </div>
          <DialogClose as-child>
            <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('common.close')">
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>

        <div
          :tabindex="data?.items.length ? 0 : undefined"
          class="min-h-0 overflow-auto overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div v-if="loading" role="status" class="p-6 text-center text-sm text-muted-foreground">{{ t('common.loading') }}</div>
          <div v-else-if="loadFailed" role="alert" class="flex flex-col items-center gap-3 p-6 text-sm">
            {{ t('bookMetadataFetch.report.authorLoadFailed') }}
            <Button type="button" variant="outline" size="sm" @click="reload">{{ t('common.retry') }}</Button>
          </div>
          <div v-else-if="!data?.items.length" role="status" class="p-6 text-center text-sm text-muted-foreground">
            {{ t('bookMetadataFetch.report.noFailedItems') }}
          </div>
          <table v-else class="w-full text-xs">
            <thead class="sticky top-0 border-b border-border bg-background">
              <tr>
                <th scope="col" class="px-3 py-2 text-start font-medium text-muted-foreground">{{ t('bookMetadataFetch.report.columns.author') }}</th>
                <th scope="col" class="px-3 py-2 text-start font-medium text-muted-foreground">{{ t('bookMetadataFetch.report.columns.error') }}</th>
                <th scope="col" class="px-3 py-2 text-end font-medium text-muted-foreground">{{ t('bookMetadataFetch.report.columns.http') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in data.items" :key="item.authorId" class="border-b border-border/50 align-top hover:bg-muted/40">
                <td class="wrap-anywhere px-3 py-2">{{ item.name ?? t('bookMetadataFetch.report.authorFallback', { id: item.authorId }) }}</td>
                <td class="wrap-anywhere px-3 py-2 text-muted-foreground">{{ item.error ?? '-' }}</td>
                <td class="px-3 py-2 text-end text-muted-foreground">{{ item.httpStatus ?? '-' }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div
          v-if="data && data.total > 0 && !loadFailed"
          class="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-3"
        >
          <div v-if="pageCount > 1" class="me-auto flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" :disabled="loading || retrying || page <= 1" @click="previousPage">
              {{ t('common.previous') }}
            </Button>
            <span role="status" class="text-xs text-muted-foreground">{{ formatNumber(page) }} / {{ formatNumber(pageCount) }}</span>
            <Button type="button" variant="outline" size="sm" :disabled="loading || retrying || page >= pageCount" @click="nextPage">
              {{ t('common.next') }}
            </Button>
          </div>
          <Button type="button" size="sm" :disabled="loading || retrying" @click="handleRetryAll">
            <RefreshCw :class="retrying ? 'animate-spin motion-reduce:animate-none' : ''" aria-hidden="true" />
            {{ t('bookMetadataFetch.report.retryAllFailed') }}
          </Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
