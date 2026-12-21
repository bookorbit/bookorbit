<script setup lang="ts">
import { computed, onMounted } from 'vue'
import type { AudiobookUpNextItem } from '@bookorbit/types'
import { ArrowDown, ArrowUp, ArrowUpToLine, Ellipsis, ListMusic, Play, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { useAudiobookUpNext } from '../composables/useAudiobookUpNext'
import { usePlayerFormat } from '../composables/usePlayerFormat'

const { t } = useI18n()
const format = usePlayerFormat()
const player = useAudiobookPlayer()
const upNext = useAudiobookUpNext()
const { coverUrl } = useCoverVersions()

const items = computed(() => upNext.items.value.filter((item) => item.bookId !== player.session.value?.bookId))
const seriesName = computed(() => player.session.value?.seriesName ?? null)

function thumb(item: AudiobookUpNextItem): string | null {
  return item.hasCover ? coverUrl(item.bookId, 'thumbnail', item.coverVersion ?? undefined, 'audio') : null
}
function detail(item: AudiobookUpNextItem): string {
  const parts = [item.author, item.durationMs ? format.length(item.durationMs / 1000) : ''].filter(Boolean)
  return parts.length === 2 ? t('audioPlayer.upNext.detail', { author: parts[0], length: parts[1] }) : (parts[0] ?? '')
}
async function handleRemove(item: AudiobookUpNextItem) {
  if (!(await upNext.remove(item.bookId))) toast.error(t('audioPlayer.upNext.failed'))
}
async function handleMove(item: AudiobookUpNextItem, offset: number) {
  const index = upNext.items.value.findIndex((entry) => entry.bookId === item.bookId)
  if (!(await upNext.move(item.bookId, offset === 0 ? 0 : index + offset))) toast.error(t('audioPlayer.upNext.failed'))
}
async function handlePlayNow(item: AudiobookUpNextItem) {
  void upNext.remove(item.bookId)
  await player.open(item.bookId, null, { autoplay: true, restartIfFinished: true })
}

onMounted(() => void upNext.load(true))
</script>

<template>
  <div class="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
    <div v-if="items.length === 0" class="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <ListMusic class="size-6 text-muted-foreground" aria-hidden="true" />
      <p class="text-sm font-medium text-foreground">{{ t('audioPlayer.upNext.empty') }}</p>
      <p class="text-xs text-muted-foreground">
        {{ seriesName ? t('audioPlayer.upNext.emptySeries', { series: seriesName }) : t('audioPlayer.upNext.emptyHint') }}
      </p>
    </div>
    <template v-else>
      <p class="px-1 pb-2 text-xs text-muted-foreground">
        {{ seriesName ? t('audioPlayer.upNext.thenSeries', { series: seriesName }) : t('audioPlayer.upNext.order') }}
      </p>
      <ol class="flex flex-col gap-0.5">
        <li v-for="(item, index) in items" :key="item.bookId" class="flex min-h-[60px] items-center gap-3 rounded-lg px-2 hover:bg-foreground/5">
          <img v-if="thumb(item)" :src="thumb(item)!" alt="" class="size-11 shrink-0 rounded-md object-cover" loading="lazy" />
          <span v-else class="flex size-11 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">
            <ListMusic class="size-5" />
          </span>
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span v-if="index === 0" class="text-[11px] font-semibold text-primary">{{ t('audioPlayer.upNext.playsNext') }}</span>
            <span class="truncate text-sm font-semibold text-foreground" :title="item.title">{{ item.title }}</span>
            <span class="truncate text-xs text-muted-foreground" :title="detail(item)">{{ detail(item) }}</span>
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                :aria-label="t('audioPlayer.upNext.actions', { title: item.title })"
                class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Ellipsis class="size-4" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem @click="handlePlayNow(item)">
                <Play class="me-2 size-4" aria-hidden="true" />
                {{ t('audioPlayer.upNext.playNow') }}
              </DropdownMenuItem>
              <DropdownMenuItem v-if="index > 0" @click="handleMove(item, 0)">
                <ArrowUpToLine class="me-2 size-4" aria-hidden="true" />
                {{ t('audioPlayer.upNext.moveToTop') }}
              </DropdownMenuItem>
              <DropdownMenuItem v-if="index > 0" @click="handleMove(item, -1)">
                <ArrowUp class="me-2 size-4" aria-hidden="true" />
                {{ t('audioPlayer.upNext.moveUp') }}
              </DropdownMenuItem>
              <DropdownMenuItem v-if="index < items.length - 1" @click="handleMove(item, 1)">
                <ArrowDown class="me-2 size-4" aria-hidden="true" />
                {{ t('audioPlayer.upNext.moveDown') }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            :aria-label="t('audioPlayer.upNext.remove', { title: item.title })"
            :title="t('audioPlayer.upNext.remove', { title: item.title })"
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="handleRemove(item)"
          >
            <X class="size-4" aria-hidden="true" />
          </button>
        </li>
      </ol>
    </template>
  </div>
</template>
