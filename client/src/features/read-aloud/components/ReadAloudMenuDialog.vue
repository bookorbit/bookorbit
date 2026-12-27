<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { Permission, type CreateReadAloudJobRequest } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import type { ReadAloudMenuRequest } from '../composables/useReadAloudMenuRequest'
import { useReadAloud } from '../composables/useReadAloud'
import { resolveReadAloudEntry } from '../lib/read-aloud'
import ReadAloudDialog from './ReadAloudDialog.vue'

const props = defineProps<{ request: ReadAloudMenuRequest }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const { user } = useAuth()
const { hasPermission, isDemoRestrictedAccount } = usePermissions()
const enabled = computed(() => hasPermission(Permission.LibraryGenerateReadAloud) && !isDemoRestrictedAccount.value)
const { capability, job, loading, loadFailed, action, create } = useReadAloud({
  bookId: computed(() => props.request.bookId),
  fileIds: computed(() => props.request.fileIds),
  viewerId: computed(() => user.value?.id ?? null),
  enabled,
})
const entry = computed(() =>
  resolveReadAloudEntry({ enabled: enabled.value, capability: capability.value, job: job.value, loadFailed: loadFailed.value }),
)
const editing = computed(() => capability.value !== null && entry.value.kind === 'available')
const error = ref<string | null>(null)

const message = computed(() => {
  if (loading.value || (enabled.value && !capability.value && !loadFailed.value)) return 'book.generation.checkingReadAloud'
  if (entry.value.kind === 'loadFailed') return 'book.detail.files.readAloud.loadFailed'
  if (entry.value.kind === 'unavailable') return entry.value.reasonKey
  return 'book.generation.readAloudUnavailable'
})

function handleClose() {
  if (action.value !== 'create') emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) handleClose()
}

function handleCloseAutoFocus(event: Event) {
  if (!props.request.opener?.isConnected) return
  event.preventDefault()
  props.request.opener.focus()
}

async function handleCreate(input: CreateReadAloudJobRequest) {
  error.value = null
  const result = await create(input)
  if (result.ok) {
    toast.success(t(input.output === 'sync_only' ? 'book.generation.singleSyncOnlyQueued' : 'book.generation.singleReadAloudQueued'))
    emit('close')
  } else {
    error.value = result.errorKey
  }
}
</script>

<template>
  <ReadAloudDialog
    v-if="editing && capability"
    open
    :opener="request.opener"
    :book-title="request.title"
    :capability="capability"
    :default-language="request.language"
    :initial="null"
    :busy="action === 'create'"
    :error="error"
    @close="handleClose"
    @create="handleCreate"
  />
  <DialogRoot v-else open @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-[70] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @close-auto-focus="handleCloseAutoFocus"
      >
        <DialogTitle class="text-lg font-semibold text-foreground">{{ t('book.actions.createReadAloud') }}</DialogTitle>
        <DialogDescription class="mt-2 text-sm text-muted-foreground">
          <span v-if="request.title" class="mb-1 block break-words font-medium text-foreground">{{ request.title }}</span>
          <span role="status">{{ t(message) }}</span>
        </DialogDescription>
        <div class="mt-5 flex justify-end">
          <Button variant="outline" @click="handleClose">{{ t('common.close') }}</Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
