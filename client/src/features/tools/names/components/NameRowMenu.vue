<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUpRight, Ellipsis, EqualNot, GitMerge, PanelRight, Pencil, SpellCheck, Split, Trash2 } from '@lucide/vue'
import { SPLITTABLE_NAME_KINDS, type EntityType, type NameId } from '@bookorbit/types'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { nameBooksRoute } from '../lib/links'
import type { NameAction } from '../lib/table'

const props = withDefaults(
  defineProps<{
    kind: EntityType
    id: NameId
    name: string
    /** What this list has no button of its own for, in the order it is offered. */
    actions: readonly NameAction[]
    phone?: boolean
  }>(),
  { phone: false },
)
const emit = defineEmits<{ pick: [action: NameAction] }>()

const { t } = useI18n()

const ICONS: Record<NameAction, Component> = {
  open: PanelRight,
  rename: Pencil,
  'sort-name': SpellCheck,
  merge: GitMerge,
  split: Split,
  'keep-apart': EqualNot,
  delete: Trash2,
}

const shown = computed(() =>
  props.actions.filter((action) => {
    if (action === 'split') return SPLITTABLE_NAME_KINDS.includes(props.kind)
    return action !== 'sort-name' || props.kind === 'author'
  }),
)
const plain = computed(() => shown.value.filter((action) => action !== 'delete'))
const books = computed(() => nameBooksRoute(props.kind, props.id))

/** Editing puts a field in the row. It has to wait for the menu, which keeps the focus to itself until it is gone. */
let edit: NameAction | null = null

function handlePick(action: NameAction) {
  if (action === 'rename' || action === 'sort-name') edit = action
  else emit('pick', action)
}

function handleClosed(event: Event) {
  if (!edit) return
  event.preventDefault()
  emit('pick', edit)
  edit = null
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        :aria-label="t('tools.names.moreFor', { name })"
        class="grid shrink-0 place-items-center rounded-md text-foreground transition-colors hover:bg-surface-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-surface-4"
        :class="phone ? 'size-11' : 'size-7'"
      >
        <Ellipsis :size="phone ? 18 : 14" class="shrink-0" aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="min-w-48" @close-auto-focus="handleClosed">
      <DropdownMenuItem v-for="action in plain" :key="action" @select="handlePick(action)">
        <component :is="ICONS[action]" aria-hidden="true" />
        {{ t(`tools.names.actions.${action}`) }}
      </DropdownMenuItem>
      <DropdownMenuItem v-if="books" as-child>
        <RouterLink :to="books">
          <ArrowUpRight aria-hidden="true" />
          {{ t(`tools.names.openPage.${kind}`) }}
        </RouterLink>
      </DropdownMenuItem>
      <template v-if="shown.includes('delete')">
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" @select="handlePick('delete')">
          <Trash2 aria-hidden="true" />
          {{ t('tools.names.actions.delete') }}
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
