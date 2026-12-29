<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { CAWPILE_SLOTS } from '@bookorbit/types'
import type { CawpileRating, CawpileScores, SaveCawpileRequest } from '@bookorbit/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { useCawpileSetting } from '../../composables/useCawpileSetting'
import type { CawpileAction, CawpilePersist } from '../../lib/cawpile'
import CawpileChip from './CawpileChip.vue'
import CawpileEditor from './CawpileEditor.vue'

/**
 * The CAWPILE chip and the editor it opens: a popover under the chip in a window, a bottom sheet
 * on a phone, the same switch the browse bar panels make. Both layers sit above the History side
 * panel, which is itself stacked over the page. Renders nothing while the account setting is off.
 */
const props = withDefaults(
  defineProps<{
    cawpile: CawpileRating | null | undefined
    /** The stars shown beside the chip. */
    stars: number | null
    persist: CawpilePersist
    size?: 'md' | 'sm'
    /** The rating is locked: a scored chip shows its score and opens nothing; an empty one is not shown. */
    readonly?: boolean
    /** The stars beside it are busy. */
    disabled?: boolean
  }>(),
  { size: 'md' },
)

const { t } = useI18n()
const { enabled } = useCawpileSetting()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('sm')
const open = ref(false)
const busy = ref<CawpileAction | null>(null)
const editor = ref<InstanceType<typeof CawpileEditor> | null>(null)

const rating = computed(() => props.cawpile ?? null)
const visible = computed(() => enabled.value && (!props.readonly || rating.value !== null))
const motionClass = 'motion-reduce:data-[state=open]:animate-none motion-reduce:data-[state=closed]:animate-none'

async function run(action: CawpileAction, request: SaveCawpileRequest | null) {
  if (busy.value) return
  busy.value = action
  let saved = false
  try {
    saved = await props.persist(request)
  } catch {
    saved = false
  } finally {
    busy.value = null
  }
  // Match leaves the editor open: the scores are unchanged and the note simply goes away.
  if (saved && action !== 'match') {
    open.value = false
    return
  }
  if (!saved) toast.error(action === 'remove' ? t('cawpile.editor.removeFailed') : t('cawpile.editor.saveFailed'))
  await nextTick()
  editor.value?.restoreFocus()
}

function handleSave(request: SaveCawpileRequest) {
  void run('save', request)
}

function handleRemove() {
  void run('remove', null)
}

function handleMatch() {
  const current = rating.value
  if (!current) return
  const scores = Object.fromEntries(CAWPILE_SLOTS.map((slot) => [slot, current.scores[slot]])) as CawpileScores
  void run('match', { variant: current.variant, scores })
}

function handleOpenAutoFocus(event: Event) {
  event.preventDefault()
  editor.value?.focusFirst()
}
</script>

<template>
  <span v-if="visible" class="inline-flex" data-cawpile-rating>
    <CawpileChip v-if="readonly" :cawpile="rating" :stars="stars" :size="size" readonly />
    <Sheet v-else-if="isPhone" v-model:open="open">
      <SheetTrigger as-child>
        <CawpileChip :cawpile="rating" :stars="stars" :size="size" :disabled="disabled" />
      </SheetTrigger>
      <SheetContent
        side="bottom"
        hide-close
        :aria-describedby="undefined"
        :class="['z-[70] max-h-[86dvh] gap-0 rounded-t-[18px] bg-popover text-popover-foreground', motionClass]"
        @open-auto-focus="handleOpenAutoFocus"
      >
        <div class="mx-auto mt-2 mb-2.5 h-1 w-9 shrink-0 rounded-full bg-border" aria-hidden="true" />
        <CawpileEditor
          ref="editor"
          layout="sheet"
          :saved="rating"
          :stars="stars"
          :busy="busy"
          @save="handleSave"
          @remove="handleRemove"
          @match="handleMatch"
        />
      </SheetContent>
    </Sheet>
    <Popover v-else v-model:open="open">
      <PopoverTrigger as-child>
        <CawpileChip :cawpile="rating" :stars="stars" :size="size" :disabled="disabled" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        :side-offset="8"
        :collision-padding="8"
        :class="[
          'z-[70] flex max-h-(--reka-popover-content-available-height) w-[440px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-xl p-0 shadow-xl',
          motionClass,
        ]"
        @open-auto-focus="handleOpenAutoFocus"
      >
        <CawpileEditor
          ref="editor"
          layout="popover"
          :saved="rating"
          :stars="stars"
          :busy="busy"
          @save="handleSave"
          @remove="handleRemove"
          @match="handleMatch"
        />
      </PopoverContent>
    </Popover>
  </span>
</template>
