<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Columns2, Rows3 } from '@lucide/vue'
import type { DashboardShelfLayout } from '@bookorbit/types'

import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { SHELF_LAYOUT } from '../../composables/useDashboardConfig'
import type { DashboardOptions } from '../../composables/useDashboardDraft'

/** What holds for the whole dashboard rather than for one card or shelf. */
const open = defineModel<boolean>('open', { required: true })
const options = defineModel<DashboardOptions>('options', { required: true })

const { t } = useI18n()
const { libraries } = useLibraries()
const { isDemoRestrictedAccount } = usePermissions()

const LAYOUTS = [
  { value: SHELF_LAYOUT.WIDE, icon: Rows3, name: 'wide', note: 'wideDescription' },
  { value: SHELF_LAYOUT.TWO_COLUMNS, icon: Columns2, name: 'twoColumns', note: 'twoColumnsDescription' },
] as const

const isEvery = computed(() => options.value.libraryIds === null)
const chosen = computed(() => {
  const ids = options.value.libraryIds
  return new Set(libraries.value.filter((library) => ids === null || ids.includes(library.id)).map((library) => library.id))
})

function change(next: Partial<DashboardOptions>) {
  options.value = { ...options.value, ...next }
}

function handleEveryLibrary(every: boolean) {
  change({ libraryIds: every ? null : libraries.value.map((library) => library.id) })
}

function toggleLibrary(id: number) {
  const next = new Set(chosen.value)
  if (!next.delete(id)) next.add(id)
  change({ libraryIds: libraries.value.filter((library) => next.has(library.id)).map((library) => library.id) })
}

/** A dashboard of no libraries has nothing to show, so the last one stays. */
function isLastChosen(id: number): boolean {
  return chosen.value.size === 1 && chosen.value.has(id)
}

function setLayout(shelfLayout: DashboardShelfLayout) {
  change({ shelfLayout })
}

function handleSync(syncShelves: boolean) {
  change({ syncShelves })
}
</script>

<template>
  <Sheet v-model:open="open">
    <SheetContent side="right" class="flex w-[90vw] flex-col gap-0 p-0 sm:max-w-md">
      <SheetHeader class="border-b border-border px-5 py-4">
        <SheetTitle class="text-base font-semibold">{{ t('dashboard.arrange.options') }}</SheetTitle>
        <SheetDescription class="text-[13px] text-muted-foreground">{{ t('dashboard.arrange.optionsDescription') }}</SheetDescription>
      </SheetHeader>

      <div class="flex-1 space-y-7 overflow-y-auto px-5 py-5">
        <fieldset>
          <legend class="text-sm font-semibold text-foreground">{{ t('dashboard.settings.libraryScope.title') }}</legend>
          <p class="mt-1 text-[13px] text-muted-foreground">{{ t('dashboard.settings.libraryScope.description') }}</p>
          <div class="mt-3 divide-y divide-border rounded-xl border border-border">
            <div class="flex min-h-11 items-center justify-between gap-3 px-3.5 text-sm font-medium text-foreground">
              <span aria-hidden="true">{{ t('dashboard.settings.libraryScope.allLibraries') }}</span>
              <ToggleSwitch
                :model-value="isEvery"
                :aria-label="t('dashboard.settings.libraryScope.allLibraries')"
                @update:model-value="handleEveryLibrary"
              />
            </div>
            <template v-if="!isEvery">
              <label
                v-for="library in libraries"
                :key="library.id"
                class="flex min-h-11 items-center gap-3 px-3.5 text-sm text-foreground"
                :class="isLastChosen(library.id) ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-muted/60'"
                :title="isLastChosen(library.id) ? t('dashboard.settings.libraryScope.required') : undefined"
              >
                <input
                  type="checkbox"
                  class="size-4 rounded-xs border-input accent-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  :checked="chosen.has(library.id)"
                  :disabled="isLastChosen(library.id)"
                  @change="toggleLibrary(library.id)"
                />
                <span class="min-w-0 truncate">{{ library.name }}</span>
              </label>
            </template>
          </div>
        </fieldset>

        <fieldset class="max-lg:hidden">
          <legend class="text-sm font-semibold text-foreground">{{ t('dashboard.settings.shelfLayout.title') }}</legend>
          <p class="mt-1 text-[13px] text-muted-foreground">{{ t('dashboard.settings.shelfLayout.description') }}</p>
          <div class="mt-3 grid grid-cols-2 gap-2">
            <button
              v-for="layout in LAYOUTS"
              :key="layout.value"
              type="button"
              class="flex min-w-0 flex-col items-start gap-2 rounded-xl border p-3 text-start text-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              :class="options.shelfLayout === layout.value ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/50'"
              :aria-pressed="options.shelfLayout === layout.value"
              @click="setLayout(layout.value)"
            >
              <component :is="layout.icon" :size="18" :class="{ 'text-primary': options.shelfLayout === layout.value }" aria-hidden="true" />
              <span>
                <span class="block text-sm font-medium">{{ t(`dashboard.settings.shelfLayout.${layout.name}`) }}</span>
                <span class="mt-0.5 block text-xs text-muted-foreground">{{ t(`dashboard.settings.shelfLayout.${layout.note}`) }}</span>
              </span>
            </button>
          </div>
        </fieldset>

        <div v-if="!isDemoRestrictedAccount" class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <p id="dashboard-shelf-sync" class="text-sm font-semibold text-foreground">{{ t('dashboard.settings.shelfSync.label') }}</p>
            <p class="mt-1 text-[13px] text-muted-foreground">{{ t('dashboard.settings.shelfSync.description') }}</p>
          </div>
          <ToggleSwitch :model-value="options.syncShelves" :aria-label="t('dashboard.settings.shelfSync.label')" @update:model-value="handleSync" />
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
