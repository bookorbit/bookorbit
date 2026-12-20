<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { AUDIBLE_DOMAINS, Permission } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { providerIconPath } from '@/features/book/lib/provider-icons'
import SettingsToggleField from './components/SettingsToggleField.vue'
import SettingsSection from './components/SettingsSection.vue'
import { useDiscoveryConfig } from './composables/useDiscoveryConfig'

const { t } = useI18n()
const { hasPermission } = usePermissions()
const canManage = computed(() => hasPermission(Permission.ManageMetadataConfig))
const { draft, dirty, busy, error, discard, load, save } = useDiscoveryConfig()
const noSource = computed(() => !!draft.value?.enabled && !draft.value.audible.enabled && !draft.value.goodreads.enabled)

onMounted(() => {
  if (canManage.value) void load()
})

async function handleSave() {
  if (canManage.value && dirty.value && !noSource.value && (await save())) toast.success(t('discover.settings.saved'))
}
</script>

<template>
  <div v-if="canManage" class="space-y-5">
    <div v-if="error === 'loadFailed'" role="alert" class="flex items-center justify-between gap-3 text-sm">
      {{ t('discover.settings.loadFailed') }}
      <Button variant="outline" size="sm" @click="load">{{ t('common.retry') }}</Button>
    </div>
    <p v-else-if="!draft" role="status" class="text-sm text-muted-foreground">{{ t('common.loading') }}</p>
    <form v-else class="space-y-5" @submit.prevent="handleSave">
      <section class="settings-card">
        <SettingsToggleField
          class="p-5"
          v-model="draft.enabled"
          input-id="discovery-enabled"
          :disabled="busy"
          :label="t('discover.settings.enable')"
          :brief="t('discover.admin')"
        />
      </section>
      <div class="settings-card p-5">
        <SettingsSection :title="t('discover.settings.sources')">
          <div class="flex items-start gap-3">
            <img :src="providerIconPath('audible')" class="mt-0.5 size-5 shrink-0" alt="" />
            <SettingsToggleField
              v-model="draft.audible.enabled"
              class="min-w-0 flex-1"
              input-id="discovery-audible"
              :disabled="busy || !draft.enabled"
              :label="t('discover.settings.audible')"
              :brief="t('discover.settings.audibleHint')"
            />
          </div>
          <label class="ms-8 flex max-w-xs flex-col gap-2">
            <span class="settings-label">{{ t('discover.settings.marketplace') }}</span>
            <select
              v-model="draft.audible.domain"
              :disabled="busy || !draft.enabled || !draft.audible.enabled"
              class="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option v-for="domain in AUDIBLE_DOMAINS" :key="domain" :value="domain">{{ domain }}</option>
            </select>
          </label>
          <div class="flex items-start gap-3">
            <img :src="providerIconPath('goodreads')" class="mt-0.5 size-5 shrink-0" alt="" />
            <SettingsToggleField
              v-model="draft.goodreads.enabled"
              class="min-w-0 flex-1"
              input-id="discovery-goodreads"
              :disabled="busy || !draft.enabled"
              :label="t('discover.settings.goodreads')"
              :brief="t('discover.settings.goodreadsHint')"
            />
          </div>
          <p v-if="noSource" role="alert" class="text-sm text-destructive">{{ t('discover.settings.noSource') }}</p>
        </SettingsSection>
      </div>
      <div class="settings-card p-5">
        <SettingsSection :title="t('discover.settings.locations')">
          <SettingsToggleField
            v-model="draft.book"
            input-id="discovery-book"
            :disabled="busy || !draft.enabled"
            :label="t('discover.settings.book')"
          />
          <SettingsToggleField
            v-model="draft.dashboard"
            input-id="discovery-dashboard"
            :disabled="busy || !draft.enabled"
            :label="t('discover.settings.dashboard')"
            :brief="t('discover.settings.dashboardHint')"
          />
        </SettingsSection>
      </div>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <p v-if="error === 'saveFailed'" role="alert" class="me-auto text-sm text-destructive">{{ t('discover.settings.saveFailed') }}</p>
        <Button type="button" variant="outline" :disabled="busy || !dirty" @click="discard">{{ t('common.cancel') }}</Button>
        <Button type="submit" :disabled="busy || !dirty || noSource">{{ t('common.save') }}</Button>
      </div>
    </form>
  </div>
</template>
