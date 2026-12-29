<script setup lang="ts">
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'

import SettingsField from '@/features/settings/components/SettingsField.vue'
import { hoursProblem, type HoursDraft } from '../lib/ai-hours'

/** When a feature's builds may run: at any time, or only between two times of the server's day. */
const draft = defineModel<HoursDraft>({ required: true })
defineProps<{ timeZone: string }>()

const { t } = useI18n()
const id = useId()

const error = computed(() => {
  const problem = hoursProblem(draft.value)
  return problem ? t(`settings.admin.ai.features.hours.errors.${problem}`) : null
})

const choice = computed({
  get: () => (draft.value.limited ? 'limited' : 'any'),
  set: (value: string) => {
    draft.value = { ...draft.value, limited: value === 'limited' }
  },
})

const from = computed({
  get: () => draft.value.from,
  set: (value: string) => {
    draft.value = { ...draft.value, from: value }
  },
})

const to = computed({
  get: () => draft.value.to,
  set: (value: string) => {
    draft.value = { ...draft.value, to: value }
  },
})
</script>

<template>
  <SettingsField :label="t('settings.admin.ai.features.hours.label')" :input-id="`${id}-choice`" :brief="t('settings.admin.ai.features.hours.brief')">
    <template #default="{ describedBy }">
      <select :id="`${id}-choice`" v-model="choice" class="settings-control" :aria-describedby="describedBy" data-testid="ai-hours-choice">
        <option value="any">{{ t('settings.admin.ai.features.hours.any') }}</option>
        <option value="limited">{{ t('settings.admin.ai.features.hours.limited') }}</option>
      </select>
    </template>
  </SettingsField>
  <SettingsField
    v-if="draft.limited"
    class="md:col-span-2"
    :label="t('settings.admin.ai.features.hours.between')"
    :input-id="`${id}-from`"
    :brief="t('settings.admin.ai.features.hours.serverTime', { zone: timeZone })"
    :error="error"
  >
    <template #default="{ describedBy, invalid }">
      <div class="flex items-center gap-2">
        <input
          :id="`${id}-from`"
          v-model="from"
          type="time"
          class="settings-control max-w-40 min-w-0 flex-1 tabular-nums"
          :aria-label="t('settings.admin.ai.features.hours.from')"
          :aria-describedby="describedBy"
          :aria-invalid="invalid"
          data-testid="ai-hours-from"
        />
        <span class="text-xs text-muted-foreground" aria-hidden="true">{{ t('settings.admin.ai.features.hours.and') }}</span>
        <input
          v-model="to"
          type="time"
          class="settings-control max-w-40 min-w-0 flex-1 tabular-nums"
          :aria-label="t('settings.admin.ai.features.hours.to')"
          :aria-describedby="describedBy"
          :aria-invalid="invalid"
          data-testid="ai-hours-to"
        />
      </div>
    </template>
  </SettingsField>
</template>
