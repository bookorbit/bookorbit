<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { isAudioFormat } from '@bookorbit/types'
import { ListMinus, ListPlus } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { useAudiobookUpNext } from '../composables/useAudiobookUpNext'

/** "Add to Up Next" in a book's menu, for a book with audio that is not the one playing. */
const props = defineProps<{ bookId: number; files: readonly { format?: string | null }[] }>()
const { t } = useI18n()
const upNext = useAudiobookUpNext()
const player = useAudiobookPlayer()

const hasAudio = computed(() => props.files.some((file) => !!file.format && isAudioFormat(file.format)))
const playing = computed(() => player.session.value?.bookId === props.bookId)
const queued = computed(() => upNext.has(props.bookId))

onMounted(() => void upNext.load())

async function handleSelect() {
  if (queued.value) {
    const ok = await upNext.remove(props.bookId)
    if (ok) toast.success(t('audioPlayer.upNext.removed'))
    else toast.error(t('audioPlayer.upNext.failed'))
    return
  }
  const ok = await upNext.add(props.bookId)
  if (ok) toast.success(t('audioPlayer.upNext.added'))
  else toast.error(t('audioPlayer.upNext.failed'))
}
</script>

<template>
  <DropdownMenuItem v-if="hasAudio && !playing" data-testid="book-menu-up-next" @click="handleSelect">
    <ListMinus v-if="queued" class="mr-2 size-4" aria-hidden="true" />
    <ListPlus v-else class="mr-2 size-4" aria-hidden="true" />
    {{ queued ? t('audioPlayer.upNext.inQueue') : t('audioPlayer.upNext.add') }}
  </DropdownMenuItem>
</template>
