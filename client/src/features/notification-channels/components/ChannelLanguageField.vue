<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ChevronDown, Languages } from '@lucide/vue'
import { LOCALE_LABELS, SUPPORTED_LOCALES, type Locale } from '@bookorbit/types'

import SettingsField from '@/features/settings/components/SettingsField.vue'

/** The language a shared channel writes in. */
defineProps<{ modelValue: Locale }>()
const emit = defineEmits<{ 'update:modelValue': [locale: Locale] }>()

const { t } = useI18n()

const languages = SUPPORTED_LOCALES.map((id) => ({ id, label: LOCALE_LABELS[id] })).sort((a, b) => a.label.localeCompare(b.label, 'en'))

function handleChange(event: Event) {
  emit('update:modelValue', (event.target as HTMLSelectElement).value as Locale)
}
</script>

<template>
  <SettingsField :label="t('notificationChannels.form.language')" input-id="channel-language" :brief="t('notificationChannels.form.languageHint')">
    <template #default="{ describedBy }">
      <div class="relative max-w-[18rem]">
        <Languages :size="15" class="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <select
          id="channel-language"
          class="settings-control cursor-pointer appearance-none ps-9 pe-9"
          :value="modelValue"
          :aria-describedby="describedBy"
          @change="handleChange"
        >
          <option v-for="language in languages" :key="language.id" :value="language.id" :lang="language.id">{{ language.label }}</option>
        </select>
        <ChevronDown :size="15" class="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      </div>
    </template>
  </SettingsField>
</template>
