<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pencil, Trash2, Undo2 } from '@lucide/vue'
import type { BlockedGenre, KeptApartPair, NameRule } from '@bookorbit/types'
import type { NamesContent } from '../composables/useNamesList'
import { rowClass, type NamesColumn } from '../lib/table'
import NameKindLabel from './NameKindLabel.vue'
import NameSince from './NameSince.vue'
import NamesButton from './NamesButton.vue'
import NamesIconButton from './NamesIconButton.vue'
import NamesTableFrame from './NamesTableFrame.vue'

const props = defineProps<{
  content: Extract<NamesContent, { shape: 'merges' | 'kept-apart' | 'blocked-genres' }>
  busy: boolean
  loading: boolean
}>()
const emit = defineEmits<{
  editRule: [rule: NameRule]
  forgetRule: [rule: NameRule]
  matchAgain: [pair: KeptApartPair]
  allow: [genre: BlockedGenre]
}>()

const { t } = useI18n()

const columns = computed<NamesColumn[]>(() => {
  const head = (key: string, width: number, px?: number): NamesColumn => ({ key, width, px, label: t(`tools.names.columns.${key}`) })
  const actions = (width: number, px: number): NamesColumn => ({ key: 'actions', width, px, end: true })
  switch (props.content.shape) {
    case 'merges':
      return [head('arrivesAs', 46), head('becomes', 21), head('kind', 13, 108), head('since', 10, 90), actions(10, 84)]
    case 'kept-apart':
      return [head('name', 31), head('keptApartFrom', 34), head('kind', 11, 108), head('since', 9, 90), actions(15, 134)]
    default:
      return [head('neverAdded', 50), head('takenOff', 22, 170), head('since', 13, 110), actions(15, 144)]
  }
})

const becomes = (rule: NameRule): string => (rule.to.length > 1 ? t(`tools.names.count.${rule.kind}`, { count: rule.to.length }) : (rule.to[0] ?? ''))
const pairKey = (pair: KeptApartPair): string => JSON.stringify([pair.kind, pair.idA, pair.idB])

const NAME = 'block truncate font-medium text-foreground'

function handleEdit(rule: NameRule) {
  emit('editRule', rule)
}

function handleForget(rule: NameRule) {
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
  <NamesTableFrame :columns="columns" :label="t(`tools.names.sections.${content.shape}`)" :busy="loading">
    <template #head-actions>
      <span class="sr-only">{{ t('tools.names.columns.actions') }}</span>
    </template>

    <template v-if="content.shape === 'merges'">
      <tr v-for="rule in content.data.items" :key="rule.id" :class="rowClass()">
        <td class="px-3">
          <span :class="NAME" :title="rule.from">{{ rule.from }}</span>
        </td>
        <td class="px-3">
          <span :class="NAME" :title="rule.to.join(', ')">{{ becomes(rule) }}</span>
        </td>
        <td class="px-3"><NameKindLabel :kind="rule.kind" /></td>
        <td class="px-3"><NameSince :since="rule.createdAt" /></td>
        <td class="px-3">
          <div class="flex justify-end gap-0.5">
            <NamesIconButton :icon="Pencil" :label="t('tools.names.rules.change', { name: rule.from })" @click="handleEdit(rule)" />
            <NamesIconButton
              :icon="Trash2"
              :label="t('tools.names.rules.forget', { name: rule.from })"
              danger
              :disabled="busy"
              @click="handleForget(rule)"
            />
          </div>
        </td>
      </tr>
    </template>

    <template v-else-if="content.shape === 'kept-apart'">
      <tr v-for="pair in content.data.items" :key="pairKey(pair)" :class="rowClass()">
        <td class="px-3">
          <span :class="NAME" :title="pair.nameA">{{ pair.nameA }}</span>
        </td>
        <td class="px-3">
          <span :class="NAME" :title="pair.nameB">{{ pair.nameB }}</span>
        </td>
        <td class="px-3"><NameKindLabel :kind="pair.kind" /></td>
        <td class="px-3"><NameSince :since="pair.since" /></td>
        <td class="px-3 text-end">
          <NamesButton :label="t('tools.names.apart.matchAgain')" size="row" :icon="Undo2" :disabled="busy" @click="handleMatchAgain(pair)" />
        </td>
      </tr>
    </template>

    <template v-else>
      <tr v-for="genre in content.data.items" :key="genre.name" :class="rowClass()">
        <td class="px-3">
          <span :class="NAME" :title="genre.name">{{ genre.name }}</span>
        </td>
        <td class="px-3">
          <span :class="genre.booksChanged > 0 ? 'text-foreground' : 'text-muted-foreground'">{{
            genre.booksChanged > 0 ? t('tools.names.bookCount', { count: genre.booksChanged }) : t('tools.names.blocked.noBooks')
          }}</span>
        </td>
        <td class="px-3"><NameSince :since="genre.since" /></td>
        <td class="px-3 text-end">
          <NamesButton :label="t('tools.names.blocked.allow')" size="row" :icon="Undo2" :disabled="busy" @click="handleAllow(genre)" />
        </td>
      </tr>
    </template>
  </NamesTableFrame>
</template>
