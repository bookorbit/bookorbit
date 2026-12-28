<script setup lang="ts">
import { computed, onScopeDispose, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui'
import type { EntityType, NameId, NameRow } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { fetchNames } from '../../api/names'

/** A name field that offers the names there already are, with the books each one is on. */
const props = withDefaults(
  defineProps<{ modelValue: string; kind: EntityType; label: string; placeholder?: string; without?: readonly NameId[]; phone?: boolean }>(),
  { placeholder: '', without: () => [] },
)
const emit = defineEmits<{ 'update:modelValue': [value: string]; submit: [] }>()

const { t } = useI18n()

const PAUSE_MS = 180
const SHOWN = 8
const listId = useId()
const field = ref<HTMLInputElement | null>(null)
const options = ref<NameRow[]>([])
const active = ref(-1)
const open = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let running: AbortController | null = null

const activeId = computed(() => (open.value && active.value >= 0 ? `${listId}-${active.value}` : undefined))

function stop() {
  clearTimeout(timer)
  running?.abort()
}
onScopeDispose(stop)

function close() {
  stop()
  open.value = false
  active.value = -1
}

async function search(text: string) {
  const current = new AbortController()
  running = current
  try {
    const page = await fetchNames(
      props.kind,
      { filter: 'all', search: text, sort: 'bookCount', order: 'desc', page: 1, pageSize: 25 },
      current.signal,
    )
    if (running !== current) return
    options.value = page.items.filter((row) => !props.without.includes(row.id)).slice(0, SHOWN)
    active.value = -1
    // Written out in full there is nothing left to suggest, and the list would cover what the dialog says about it.
    open.value = options.value.length > 0 && !page.items.some((row) => row.name === text)
  } catch {
    if (running === current) open.value = false
  }
}

function handleInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  emit('update:modelValue', value)
  stop()
  if (value.trim()) timer = setTimeout(() => void search(value.trim()), PAUSE_MS)
  else close()
}

function pick(row: NameRow) {
  emit('update:modelValue', row.name)
  close()
}

function handleKeydown(event: KeyboardEvent) {
  const picked = options.value[active.value]
  if (event.key === 'Enter') {
    event.preventDefault()
    if (open.value && picked) pick(picked)
    else emit('submit')
    return
  }
  if (!open.value) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    active.value = Math.min(Math.max(active.value + step, -1), options.value.length - 1)
  } else if (event.key === 'Escape') {
    event.stopPropagation()
    close()
  }
}

function handleOpenChange(value: boolean) {
  if (!value) close()
}

function keepFocus(event: Event) {
  event.preventDefault()
}

defineExpose({ focus: () => field.value?.focus() })
</script>

<template>
  <PopoverRoot :open="open" @update:open="handleOpenChange">
    <PopoverAnchor as-child>
      <input
        ref="field"
        :value="modelValue"
        type="text"
        role="combobox"
        maxlength="500"
        autocomplete="off"
        :placeholder="placeholder"
        :aria-label="label"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="open ? listId : undefined"
        :aria-activedescendant="activeId"
        class="w-full min-w-0 rounded-md border border-input bg-background text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/50"
        :class="phone ? 'h-9 px-2.5 text-base' : 'h-8 px-2.5 text-sm'"
        @input="handleInput"
        @keydown="handleKeydown"
        @blur="close"
      />
    </PopoverAnchor>
    <PopoverPortal>
      <PopoverContent
        :side-offset="6"
        align="start"
        class="z-[80] w-(--reka-popover-trigger-width) rounded-md border border-border bg-popover p-1 shadow-lg focus-visible:outline-none"
        @open-auto-focus="keepFocus"
        @close-auto-focus="keepFocus"
        @mousedown="keepFocus"
      >
        <ul :id="listId" role="listbox" :aria-label="t('tools.names.suggestions')">
          <li
            v-for="(row, index) in options"
            :id="`${listId}-${index}`"
            :key="row.id"
            role="option"
            :aria-selected="index === active"
            class="flex h-8 cursor-pointer items-center gap-3 rounded-sm px-2 text-sm text-foreground hover:bg-accent"
            :class="index === active ? 'bg-accent' : ''"
            @click="pick(row)"
          >
            <span class="min-w-0 flex-1 truncate">{{ row.name }}</span>
            <span class="text-xs tabular-nums text-muted-foreground">{{ formatNumber(row.bookCount) }}</span>
          </li>
        </ul>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
