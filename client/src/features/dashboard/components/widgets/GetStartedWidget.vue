<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { Check, ChevronDown, ChevronRight, X } from '@lucide/vue'
import type { GetStartedStepId, GetStartedWidgetData } from '@bookorbit/types'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { formatNumber } from '@/i18n/formatters'
import { ANDROID_PLAY_STORE_URL, IOS_APP_STORE_URL } from '@/lib/app-links'
import { useGoalEditor } from '../../composables/useGoalEditor'
import { WIDGET_ICON_ACTION } from '../../lib/widget-actions'
import WidgetCard from '../WidgetCard.vue'

const STEP_KEYS = { 'open-book': 'openBook', 'set-goal': 'setGoal', 'connect-device': 'connectDevice', 'use-app': 'getMobileApp' } as const
const STEP_ACTION_CLASS =
  'flex items-center gap-3 rounded-lg px-2 text-start text-[13.5px] font-semibold text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset'

const props = defineProps<{ steps: GetStartedWidgetData['steps'] }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const { hasPermission } = usePermissions()
const { editGoal } = useGoalEditor()
const { libraries } = useLibraries()

const doneCount = computed(() => props.steps.filter((step) => step.done).length)
const rows = computed(() =>
  props.steps.map((step) => ({ ...step, title: t(`dashboard.widgets.getStarted.steps.${STEP_KEYS[step.id]}`), ...actionOf(step.id) })),
)

function actionOf(id: GetStartedStepId): { is: unknown; attrs: Record<string, unknown> } | undefined {
  const link = (to: RouteLocationRaw) => ({ is: RouterLink, attrs: { to } })
  switch (id) {
    case 'open-book':
      return link(libraries.value.length === 1 ? { name: 'library', params: { id: libraries.value[0]!.id } } : { name: 'libraries' })
    case 'connect-device':
      return link({ name: hasPermission('kobo_sync') ? 'settings-kobo' : 'settings-koreader' })
    case 'use-app':
      return
    case 'set-goal':
      return { is: 'button', attrs: { type: 'button', onClick: editGoal } }
  }
}

function handleClose() {
  emit('close')
}
</script>

<template>
  <WidgetCard type="get-started" :title="t('dashboard.widgets.getStarted.title')">
    <template #side>
      <div class="-me-1.5 flex items-center gap-1">
        <span>{{ t('dashboard.widgets.getStarted.progress', { done: formatNumber(doneCount), total: formatNumber(steps.length) }) }}</span>
        <button
          type="button"
          :title="t('dashboard.widgets.getStarted.close')"
          :aria-label="t('dashboard.widgets.getStarted.close')"
          :class="WIDGET_ICON_ACTION"
          @click="handleClose"
        >
          <X :size="15" aria-hidden="true" />
        </button>
      </div>
    </template>

    <ul class="-mx-2 grid flex-1 auto-rows-fr gap-0.5">
      <li v-for="row in rows" :key="row.id" class="grid min-w-0">
        <span v-if="row.done" class="flex items-center gap-3 px-2 text-[13.5px] text-muted-foreground">
          <span class="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check :size="12" :stroke-width="3" aria-hidden="true" />
          </span>
          <span class="min-w-0 truncate line-through">{{ row.title }}</span>
          <span class="sr-only">{{ t('dashboard.widgets.getStarted.done') }}</span>
        </span>
        <component :is="row.is" v-else-if="row.id !== 'use-app'" v-bind="row.attrs" :class="STEP_ACTION_CLASS">
          <span class="size-5 shrink-0 rounded-full border-2 border-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{{ row.title }}</span>
          <ChevronRight :size="16" class="shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
        </component>
        <DropdownMenu v-else>
          <DropdownMenuTrigger :class="STEP_ACTION_CLASS">
            <span class="size-5 shrink-0 rounded-full border-2 border-muted-foreground" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate">{{ row.title }}</span>
            <ChevronDown :size="16" class="shrink-0 text-muted-foreground" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem as-child>
              <a :href="IOS_APP_STORE_URL" target="_blank" rel="noopener noreferrer">{{ t('common.appStores.appStore') }}</a>
            </DropdownMenuItem>
            <DropdownMenuItem as-child>
              <a :href="ANDROID_PLAY_STORE_URL" target="_blank" rel="noopener noreferrer">{{ t('common.appStores.googlePlay') }}</a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    </ul>
  </WidgetCard>
</template>
