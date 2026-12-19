<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertCircle, FolderOpen, Loader2, Send, Tablet } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useRemarkableSend } from '../composables/useRemarkableSend'

const props = defineProps<{
  open: boolean
  bookId: number
  bookTitle?: string
  fileId?: number
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const { t } = useI18n()
const { sending, loadingFolders, folders, error, defaultTargetFolder, activeTransportMode, ensureSettingsLoaded, loadFolders, send } = useRemarkableSend()

const folderMode = ref<'root' | 'folder'>('root')
const customFolder = ref('')

const dialogTitle = computed(() => t('remarkable.send.title'))
const dialogDescription = computed(() => {
  if (activeTransportMode.value === 'ssh') {
    return props.bookTitle
      ? t('remarkable.send.descriptionSshWithTitle', { title: props.bookTitle })
      : t('remarkable.send.descriptionSsh')
  }
  return props.bookTitle ? t('remarkable.send.descriptionWithTitle', { title: props.bookTitle }) : t('remarkable.send.description')
})

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return
    await ensureSettingsLoaded()
    customFolder.value = defaultTargetFolder.value
    folderMode.value = defaultTargetFolder.value ? 'folder' : 'root'
  },
)

function handleOpenChange(value: boolean) {
  emit('update:open', value)
}

function handleCancel() {
  emit('update:open', false)
}

function handleSelectRootMode() {
  folderMode.value = 'root'
  customFolder.value = ''
}

function handleSelectFolderMode() {
  folderMode.value = 'folder'
}

async function handleLoadFolders() {
  await loadFolders()
}

function handleFolderPick(event: Event) {
  const target = event.target as HTMLSelectElement
  if (target.value) {
    customFolder.value = target.value
  }
}

async function handleSend() {
  const targetFolder = folderMode.value === 'folder' ? customFolder.value.trim() : ''
  const result = await send({
    bookId: props.bookId,
    ...(props.fileId !== undefined ? { fileId: props.fileId } : {}),
    targetFolder,
  })
  if (result) {
    const destination = result.targetFolder || t('remarkable.send.rootLabel')
    const message = result.convertedFrom
      ? t('remarkable.send.successConverted', {
          title: result.visibleName,
          from: result.convertedFrom.toUpperCase(),
          destination,
        })
      : t('remarkable.send.success', { title: result.visibleName, destination })
    toast.success(message)
    emit('update:open', false)
  } else {
    toast.error(error.value ?? t('remarkable.send.failed'))
  }
}
</script>

<template>
  <Sheet :open="props.open" @update:open="handleOpenChange">
    <SheetContent class="sm:max-w-md flex flex-col">
      <SheetHeader>
        <SheetTitle class="flex items-center gap-2">
          <Tablet class="size-4 text-primary" />
          {{ dialogTitle }}
        </SheetTitle>
        <SheetDescription>{{ dialogDescription }}</SheetDescription>
      </SheetHeader>

      <div class="space-y-4 py-4 flex-1">
        <div v-if="error" class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2">
          <AlertCircle class="size-3.5 shrink-0 text-destructive mt-0.5" />
          <p class="text-xs text-destructive leading-relaxed">{{ error }}</p>
        </div>

        <div class="space-y-2">
          <p class="text-xs font-medium text-muted-foreground">{{ t('remarkable.send.destinationLabel') }}</p>
          <div class="flex gap-2">
            <Button size="sm" :variant="folderMode === 'root' ? 'default' : 'outline'" @click="handleSelectRootMode">
              {{ t('settings.remarkable.modeRoot') }}
            </Button>
            <Button size="sm" :variant="folderMode === 'folder' ? 'default' : 'outline'" @click="handleSelectFolderMode">
              <FolderOpen class="size-3.5 mr-1.5" />
              {{ t('settings.remarkable.modeFolder') }}
            </Button>
          </div>

          <div v-if="folderMode === 'folder'" class="space-y-2 pt-1">
            <div class="flex gap-2">
              <input
                v-model="customFolder"
                type="text"
                :placeholder="t('settings.remarkable.folderPlaceholder')"
                class="flex-1 h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <Button variant="outline" size="sm" :disabled="loadingFolders" @click="handleLoadFolders">
                <Loader2 v-if="loadingFolders" class="size-3.5 animate-spin" />
                <FolderOpen v-else class="size-3.5" />
              </Button>
            </div>
            <select
              v-if="folders.length > 0"
              class="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              @change="handleFolderPick"
            >
              <option value="">{{ t('settings.remarkable.selectExistingFolder') }}</option>
              <option v-for="folder in folders" :key="folder.id" :value="folder.path">
                {{ folder.path }}
              </option>
            </select>
          </div>
        </div>
      </div>

      <SheetFooter class="flex flex-row justify-end gap-2">
        <Button variant="outline" :disabled="sending" @click="handleCancel">
          {{ t('remarkable.send.cancel') }}
        </Button>
        <Button :disabled="sending" @click="handleSend">
          <Loader2 v-if="sending" class="size-4 mr-2 animate-spin" />
          <Send v-else class="size-4 mr-2" />
          {{ t('remarkable.send.submit') }}
        </Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
</template>
