<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { TITLE_ORDER_MODES, type TitleOrderMode } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { useTitleOrderPreference } from '@/composables/useTitleOrderPreference'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'

const { t } = useI18n()
const { mode, loaded, loading, saving, load, setMode } = useTitleOrderPreference()
const { ensureAppInfo, supportsFeature } = useAppInfo()

const hintId = `title-order-hint-${useId()}`
const groupName = `title-order-mode-${useId()}`
const loadFailed = ref(false)

const supported = computed(() => supportsFeature('title-sorting'))
const controlsDisabled = computed(() => !loaded.value || loading.value || saving.value)
const options = computed(() =>
  TITLE_ORDER_MODES.map((value) => ({
    value,
    label: t(`settings.appearance.behavior.titleOrder.${value}.label`),
    hint: t(`settings.appearance.behavior.titleOrder.${value}.hint`),
  })),
)

async function loadMode() {
  loadFailed.value = !(await load())
}

async function handleChange(event: Event) {
  const next = (event.target as HTMLInputElement).value as TitleOrderMode
  if (await setMode(next)) toast.success(t('settings.appearance.behavior.titleOrder.saved'))
  else {
    // The browser changed the native radio group before the request.
    await nextTick()
    const group = (event.target as HTMLInputElement).closest('fieldset')
    for (const radio of group?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? []) radio.checked = radio.value === mode.value
    toast.error(t('settings.appearance.behavior.titleOrder.saveFailed'))
  }
}

async function handleRetry() {
  await loadMode()
}

onMounted(async () => {
  await ensureAppInfo()
  if (supported.value) await loadMode()
})
</script>

<template>
  <section v-if="supported" class="mt-5" data-testid="title-order-setting">
    <p class="settings-group-label">{{ t('settings.appearance.behavior.titleOrder.title') }}</p>
    <div class="settings-card">
      <div class="bg-card px-4 py-3 md:px-5 md:py-3.5">
        <p :id="hintId" class="settings-hint mt-0">{{ t('settings.appearance.behavior.titleOrder.hint') }}</p>
        <fieldset class="mt-3 space-y-2" :disabled="controlsDisabled" :aria-describedby="hintId" :aria-busy="loading || saving">
          <legend class="sr-only">{{ t('settings.appearance.behavior.titleOrder.title') }}</legend>
          <label
            v-for="option in options"
            :key="option.value"
            class="flex cursor-pointer items-start gap-2.5 rounded-md border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-not-allowed"
            :class="mode === option.value ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'"
          >
            <input
              type="radio"
              :name="groupName"
              :value="option.value"
              :checked="mode === option.value"
              :data-testid="`title-order-${option.value}`"
              class="mt-0.5 size-4 shrink-0 accent-primary"
              @change="handleChange"
            />
            <span class="min-w-0">
              <span class="block text-sm font-medium text-foreground">{{ option.label }}</span>
              <span class="block text-xs text-muted-foreground">{{ option.hint }}</span>
            </span>
          </label>
        </fieldset>
        <div v-if="loadFailed" class="mt-3 flex flex-wrap items-center gap-3" role="status" data-testid="title-order-load-failed">
          <p class="text-xs text-destructive">{{ t('settings.appearance.behavior.titleOrder.loadFailed') }}</p>
          <Button variant="outline" size="sm" type="button" :disabled="loading" @click="handleRetry">
            {{ t('settings.appearance.behavior.titleOrder.retry') }}
          </Button>
        </div>
      </div>
    </div>
  </section>
</template>
