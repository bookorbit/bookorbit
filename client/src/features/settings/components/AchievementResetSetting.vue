<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RotateCcw } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useAchievementReset } from '@/features/achievements/composables/useAchievementReset'
import { formatCountingFrom } from '@/features/achievements/lib/achievement-reset'

const props = defineProps<{
  timeZone: string
  disabled: boolean
}>()

const { t } = useI18n()
const { start, date, busy, today, canSubmit, prepare, submit } = useAchievementReset(() => props.timeZone)
const open = ref(false)

function handleOpen(): void {
  if (props.disabled) return
  prepare()
  open.value = true
}

function handleCancel(): void {
  open.value = false
}

async function handleConfirm(): Promise<void> {
  if (props.disabled) return
  try {
    const result = await submit()
    if (!result) return
    open.value = false
    toast.success(
      result.countingFrom
        ? t('settings.account.achievementReset.done', { date: formatCountingFrom(result.countingFrom) })
        : t('settings.account.achievementReset.doneNoDate'),
    )
  } catch {
    toast.error(t('settings.account.achievementReset.failed'))
  }
}
</script>

<template>
  <div class="flex flex-col gap-3 px-4 py-4 md:flex-row md:items-center md:justify-between md:px-5 md:py-5">
    <div class="flex min-w-0 max-w-2xl items-start gap-2.5">
      <RotateCcw :size="16" class="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0">
        <p class="settings-label">{{ t('settings.account.achievementReset.title') }}</p>
        <p class="settings-hint">{{ t('settings.account.achievementReset.hint') }}</p>
      </div>
    </div>
    <Button variant="outline" size="sm" type="button" class="self-start md:self-auto" :disabled="disabled" @click="handleOpen">
      {{ t('settings.account.achievementReset.action') }}
    </Button>
  </div>

  <ConfirmDialog
    :open="open"
    :title="t('settings.account.achievementReset.dialogTitle')"
    :description="t('settings.account.achievementReset.dialogDescription')"
    :confirm-label="t('settings.account.achievementReset.confirm')"
    :busy="busy"
    :confirm-disabled="disabled || !canSubmit"
    @confirm="handleConfirm"
    @cancel="handleCancel"
  >
    <fieldset class="mt-4 space-y-2" :disabled="busy">
      <legend class="mb-2 text-sm font-medium text-foreground">{{ t('settings.account.achievementReset.startLegend') }}</legend>
      <label
        class="flex cursor-pointer items-start gap-2.5 rounded-md border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring"
        :class="start === 'tomorrow' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'"
      >
        <input v-model="start" type="radio" name="achievement-reset-start" value="tomorrow" class="mt-0.5 size-4 shrink-0 accent-primary" />
        <span class="min-w-0">
          <span class="block text-sm font-medium text-foreground">{{ t('settings.account.achievementReset.startTomorrow') }}</span>
          <span class="block text-xs text-muted-foreground">{{ t('settings.account.achievementReset.startTomorrowHint') }}</span>
        </span>
      </label>
      <label
        class="flex cursor-pointer items-start gap-2.5 rounded-md border p-3 transition-colors focus-within:ring-2 focus-within:ring-ring"
        :class="start === 'date' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'"
      >
        <input v-model="start" type="radio" name="achievement-reset-start" value="date" class="mt-0.5 size-4 shrink-0 accent-primary" />
        <span class="min-w-0">
          <span class="block text-sm font-medium text-foreground">{{ t('settings.account.achievementReset.startDate') }}</span>
          <span class="block text-xs text-muted-foreground">{{ t('settings.account.achievementReset.startDateHint') }}</span>
        </span>
      </label>
      <div v-if="start === 'date'" class="space-y-1.5 pt-1">
        <label for="achievement-reset-date" class="text-xs font-medium text-foreground">{{ t('settings.account.achievementReset.dateLabel') }}</label>
        <input id="achievement-reset-date" v-model="date" type="date" :max="today" required class="input-field h-9 w-full" />
      </div>
    </fieldset>
  </ConfirmDialog>
</template>
