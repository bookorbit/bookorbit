<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Plus, X } from '@lucide/vue'
import { NAMES_MAX_SPLIT, type NameSplitPreview } from '@bookorbit/types'
import { toPiece, type SplitPiece } from '../lib/pieces'
import NamePill from './NamePill.vue'
import NamesButton from './NamesButton.vue'
import NamesIconButton from './NamesIconButton.vue'

type Existing = NameSplitPreview['names'][number]['existing']

/** The names one name is split into, each in a field of its own. */
const props = defineProps<{
  pieces: readonly SplitPiece[]
  /** What the server said about each name by now: the one that already exists, or null for a new one. */
  known: ReadonlyMap<string, Existing>
  /** How many fields have to stay. */
  min: number
  phone: boolean
  /** Little room beside the fields, so what is known about a name goes below it. */
  narrow?: boolean
}>()
const emit = defineEmits<{ change: [pieces: SplitPiece[]] }>()

const { t } = useI18n()

const list = ref<HTMLElement | null>(null)
const kept = computed(() => props.pieces.filter((piece) => !piece.out))
const leftOut = computed(() => props.pieces.filter((piece) => piece.out))

const existingFor = (piece: SplitPiece): Existing => props.known.get(piece.name.trim()) ?? null
const isKnown = (piece: SplitPiece): boolean => props.known.has(piece.name.trim())

function change(piece: SplitPiece, part: Partial<SplitPiece>) {
  emit(
    'change',
    props.pieces.map((other) => (other.key === piece.key ? { ...other, ...part } : other)),
  )
}

function handleType(piece: SplitPiece, event: Event) {
  change(piece, { name: (event.target as HTMLInputElement).value })
}

function handleLeaveOut(piece: SplitPiece) {
  if (piece.name.trim()) change(piece, { out: true })
  else
    emit(
      'change',
      props.pieces.filter((other) => other.key !== piece.key),
    )
}

function handlePutBack(piece: SplitPiece) {
  change(piece, { out: false })
}

async function handleAdd() {
  emit('change', [...props.pieces, toPiece('')])
  await nextTick()
  const fields = list.value?.querySelectorAll<HTMLInputElement>('input[type="text"]')
  fields?.[fields.length - 1]?.focus()
}
</script>

<template>
  <div>
    <div ref="list" class="max-h-[40dvh] overflow-y-auto rounded-md border border-border">
      <div
        v-for="piece in kept"
        :key="piece.key"
        class="flex items-center border-b border-border last:border-b-0"
        :class="narrow ? 'flex-wrap gap-x-1.5 gap-y-1 py-2 ps-2.5 pe-1.5' : 'h-[49px] gap-3 px-3'"
      >
        <input
          :value="piece.name"
          type="text"
          maxlength="500"
          autocomplete="off"
          :aria-label="t('tools.names.columns.name')"
          class="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50"
          :class="phone ? 'text-base' : 'text-sm'"
          @input="handleType(piece, $event)"
        />
        <span class="flex shrink-0" :class="narrow ? 'order-last h-5 w-full' : 'w-[92px] justify-end'">
          <NamePill
            v-if="existingFor(piece)"
            :label="t('tools.names.bookCount', { count: existingFor(piece)!.bookCount })"
            tone="bg-muted text-muted-foreground"
            :icon="Check"
          />
          <NamePill v-else-if="isKnown(piece)" :label="t('tools.names.split.new')" tone="bg-success/12 text-success" :icon="Plus" />
        </span>
        <NamesIconButton
          :icon="X"
          :label="t('tools.names.leaveOut', { name: piece.name })"
          :disabled="kept.length <= min"
          @click="handleLeaveOut(piece)"
        />
      </div>
    </div>
    <div class="mt-2 flex flex-wrap gap-2">
      <NamesButton :label="t('tools.names.addName')" :icon="Plus" :disabled="kept.length >= NAMES_MAX_SPLIT" @click="handleAdd" />
      <NamesButton
        v-for="piece in leftOut"
        :key="piece.key"
        :label="t('tools.names.split.addBack', { name: piece.name })"
        :icon="Plus"
        :disabled="kept.length >= NAMES_MAX_SPLIT"
        @click="handlePutBack(piece)"
      />
      <slot name="actions" />
    </div>
  </div>
</template>
