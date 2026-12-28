<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeftRight, ChevronRight, Ellipsis, EqualNot, Pencil, Trash2, Undo2 } from '@lucide/vue'
import type { BlockedGenre, KeptApartPair, LookAlikePair, NameId, NameRow, NameRule } from '@bookorbit/types'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatConjunctionList, formatNumber } from '@/i18n/formatters'
import type { NamesContent } from '../composables/useNamesList'
import type { CheckedGroup } from '../composables/useSameNameGroups'
import { pairKey } from '../lib/groups'
import { SECTION_ICONS } from '../lib/kinds'
import { STATE_DOTS } from '../lib/states'
import { isRowClick } from '../lib/table'
import NamesButton from './NamesButton.vue'
import NamesCheckbox from './NamesCheckbox.vue'
import NamesIconButton from './NamesIconButton.vue'

const props = defineProps<{
  content: NamesContent
  groups: readonly CheckedGroup[]
  ticked: (row: NameRow) => boolean
  busy: boolean
}>()
const emit = defineEmits<{
  open: [id: NameId]
  toggle: [row: NameRow]
  toggleGroup: [key: string]
  swap: [key: string]
  mergePair: [pair: LookAlikePair]
  keepApart: [pair: LookAlikePair]
  editRule: [rule: NameRule]
  forgetRule: [rule: NameRule]
  matchAgain: [pair: KeptApartPair]
  allow: [genre: BlockedGenre]
}>()

const { t } = useI18n()

const statesOf = (row: NameRow) => row.states.filter((state) => state !== 'empty')
const becomes = (rule: NameRule): string => (rule.to.length > 1 ? t(`tools.names.count.${rule.kind}`, { count: rule.to.length }) : (rule.to[0] ?? ''))
const rows = computed(() => (props.content.shape === 'rows' ? props.content.data.items : []))

const ROW = 'flex h-[60px] items-center border-b border-border last:border-b-0'
const NAME = 'truncate text-sm font-medium text-foreground'

function handleRowClick(event: MouseEvent, row: NameRow) {
  if (isRowClick(event)) emit('open', row.id)
}

function handleOpen(id: NameId) {
  emit('open', id)
}

function handleToggle(row: NameRow) {
  emit('toggle', row)
}

function handleToggleGroup(group: CheckedGroup) {
  emit('toggleGroup', group.key)
}

function handleSwap(group: CheckedGroup) {
  emit('swap', group.key)
}

function handleMergePair(pair: LookAlikePair) {
  emit('mergePair', pair)
}

function handleKeepApart(pair: LookAlikePair) {
  emit('keepApart', pair)
}

function handleEditRule(rule: NameRule) {
  emit('editRule', rule)
}

function handleForgetRule(rule: NameRule) {
  emit('forgetRule', rule)
}

function handleMatchAgain(pair: KeptApartPair) {
  emit('matchAgain', pair)
}

function handleAllow(genre: BlockedGenre) {
  emit('allow', genre)
}
</script>

<template>
  <ul v-if="content.shape === 'rows'">
    <li
      v-for="row in rows"
      :key="row.id"
      :class="[ROW, ticked(row) ? 'bg-primary/8' : '']"
      class="gap-2.5 ps-4 pe-2.5"
      @click="handleRowClick($event, row)"
    >
      <NamesCheckbox :checked="ticked(row)" :label="t('tools.names.select', { name: row.name })" @toggle="handleToggle(row)" />
      <button
        type="button"
        class="flex h-full min-w-0 flex-1 items-center gap-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-haspopup="dialog"
        @click="handleOpen(row.id)"
      >
        <span class="min-w-0 flex-1">
          <span class="block" :class="NAME">{{ row.name }}</span>
          <span class="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <span class="shrink-0 tabular-nums">{{ t('tools.names.bookCount', { count: row.bookCount }) }}</span>
            <span v-for="state in statesOf(row)" :key="state" class="inline-flex shrink-0 items-center gap-1.5">
              <span class="size-[7px] shrink-0 rounded-full" :class="STATE_DOTS[state]" aria-hidden="true"></span>
              {{ t(`tools.names.states.${state}`) }}
            </span>
          </span>
        </span>
        <ChevronRight :size="16" class="shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
      </button>
    </li>
  </ul>

  <ul v-else-if="content.shape === 'same'">
    <li v-for="group in groups" :key="group.key" :class="ROW" class="gap-3 ps-4 pe-2">
      <NamesCheckbox :checked="group.ticked" :label="t('tools.names.select', { name: group.keep.name })" @toggle="handleToggleGroup(group)" />
      <button
        type="button"
        class="min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-haspopup="dialog"
        @click="handleOpen(group.keep.id)"
      >
        <span class="flex items-baseline gap-2">
          <span class="min-w-0" :class="NAME">{{ group.keep.name }}</span>
          <span class="text-xs tabular-nums text-muted-foreground">{{ formatNumber(group.bookCount) }}</span>
        </span>
        <span class="mt-0.5 block truncate text-xs text-muted-foreground">{{ formatConjunctionList(group.rest.map((row) => row.name)) }}</span>
      </button>
      <NamesIconButton
        :icon="ArrowLeftRight"
        :label="t('tools.names.same.swap', { name: group.keep.name })"
        size="touch"
        :icon-size="17"
        @click="handleSwap(group)"
      />
    </li>
  </ul>

  <ul v-else-if="content.shape === 'similar'">
    <li v-for="pair in content.data.pairs" :key="pairKey(pair)" :class="ROW" class="gap-1 ps-4 pe-2">
      <button
        type="button"
        class="min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-haspopup="dialog"
        @click="handleMergePair(pair)"
      >
        <span v-for="side in [pair.name, pair.other]" :key="side.id" class="flex items-baseline gap-2">
          <span class="min-w-0" :class="NAME">{{ side.name }}</span>
          <span class="text-xs tabular-nums text-muted-foreground">{{ formatNumber(side.bookCount) }}</span>
        </span>
      </button>
      <NamesButton :label="t('tools.names.actions.mergeNow')" size="row" class="h-9" @click="handleMergePair(pair)" />
      <NamesIconButton
        :icon="EqualNot"
        :label="t('tools.names.similar.keepPairApart', { first: pair.name.name, second: pair.other.name })"
        size="touch"
        :icon-size="17"
        :disabled="busy"
        @click="handleKeepApart(pair)"
      />
    </li>
  </ul>

  <ul v-else-if="content.shape === 'merges'">
    <li v-for="rule in content.data.items" :key="rule.id" :class="ROW" class="gap-3 ps-4 pe-2">
      <component :is="SECTION_ICONS[rule.kind]" :size="16" class="shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p :class="NAME">{{ becomes(rule) }}</p>
        <p class="mt-0.5 truncate text-xs text-muted-foreground">{{ t('tools.names.rules.from', { name: rule.from }) }}</p>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <button
            type="button"
            :aria-label="t('tools.names.moreFor', { name: rule.from })"
            class="grid size-11 shrink-0 place-items-center rounded-md text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Ellipsis :size="18" class="shrink-0" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="min-w-40">
          <DropdownMenuItem class="h-10" @select="handleEditRule(rule)"
            ><Pencil aria-hidden="true" />{{ t('tools.names.rules.changeAction') }}</DropdownMenuItem
          >
          <DropdownMenuItem class="h-10" variant="destructive" @select="handleForgetRule(rule)">
            <Trash2 aria-hidden="true" />{{ t('tools.names.rules.forgetAction') }}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  </ul>

  <ul v-else-if="content.shape === 'kept-apart'">
    <li v-for="pair in content.data.items" :key="JSON.stringify([pair.kind, pair.idA, pair.idB])" :class="ROW" class="gap-3 ps-4 pe-2">
      <component :is="SECTION_ICONS[pair.kind]" :size="16" class="shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p :class="NAME">{{ pair.nameA }}</p>
        <p class="mt-0.5 truncate text-xs text-muted-foreground">{{ pair.nameB }}</p>
      </div>
      <NamesIconButton
        :icon="Undo2"
        :label="t('tools.names.apart.matchPair', { first: pair.nameA, second: pair.nameB })"
        size="touch"
        :icon-size="17"
        :disabled="busy"
        @click="handleMatchAgain(pair)"
      />
    </li>
  </ul>

  <ul v-else>
    <li v-for="genre in content.data.items" :key="genre.name" :class="ROW" class="gap-3 ps-4 pe-2">
      <div class="min-w-0 flex-1">
        <p :class="NAME">{{ genre.name }}</p>
        <p class="mt-0.5 truncate text-xs text-muted-foreground">
          {{ genre.booksChanged > 0 ? t('tools.names.blocked.takenOff', { count: genre.booksChanged }) : t('tools.names.blocked.noBooks') }}
        </p>
      </div>
      <NamesIconButton
        :icon="Undo2"
        :label="t('tools.names.blocked.allowName', { name: genre.name })"
        size="touch"
        :icon-size="17"
        :disabled="busy"
        @click="handleAllow(genre)"
      />
    </li>
  </ul>
</template>
