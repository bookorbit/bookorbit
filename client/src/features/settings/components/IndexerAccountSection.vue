<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2, RefreshCw, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { formatDate, formatDateTime, formatNumber, formatRelativeFromNow } from '@/i18n/formatters'
import { useIndexerAccount } from '@/features/book-requests/composables/useIndexerAccount'
import SettingsSection from './SettingsSection.vue'

/**
 * What a source says about the account behind it: its class, how close it is to the limit on
 * downloads still being seeded out, and what it holds. Read when the editor opens, because the
 * figure that matters moves with every grab.
 */
const props = defineProps<{ indexerId: number }>()

const { t } = useI18n()
const { status, loading, error, load, reset } = useIndexerAccount()

watch(
  () => props.indexerId,
  (id) => void load(id),
  { immediate: true },
)
onBeforeUnmount(reset)

/** Past this share of the limit the page says so before the source starts refusing. */
const NEAR_LIMIT_SHARE = 0.8

const unsatisfied = computed(() => status.value?.unsatisfied ?? null)
const limitState = computed<'at' | 'near' | null>(() => {
  const value = unsatisfied.value
  if (!value || value.limit === null) return null
  if (value.count >= value.limit) return 'at'
  return value.count >= value.limit * NEAR_LIMIT_SHARE ? 'near' : null
})
/** A meter only where there is a limit to measure against. */
const meterShare = computed(() => {
  const value = unsatisfied.value
  return value && value.limit ? Math.min(1, value.count / value.limit) : null
})

const vipActive = computed(() => {
  const until = status.value?.vipUntil
  return until ? Date.parse(until) > Date.now() : false
})

interface Fact {
  key: string
  label: string
  value: string
}

const facts = computed<Fact[]>(() => {
  const value = status.value
  if (!value) return []
  const list: Fact[] = []
  if (value.freeleechTokens !== null) {
    list.push({ key: 'tokens', label: t('settings.system.requests.indexers.account.freeleechTokens'), value: formatNumber(value.freeleechTokens) })
  }
  if (value.bonusPoints !== null) {
    list.push({ key: 'bonus', label: t('settings.system.requests.indexers.account.bonusPoints'), value: formatNumber(value.bonusPoints) })
  }
  if (value.ratio !== null) {
    list.push({
      key: 'ratio',
      label: t('settings.system.requests.indexers.account.ratio'),
      value: formatNumber(value.ratio, { maximumFractionDigits: 2 }),
    })
  }
  return list
})

const checkedAt = computed(() => (status.value ? new Date(status.value.checkedAt) : null))
</script>

<template>
  <SettingsSection :title="t('settings.system.requests.sections.account')" :brief="t('settings.system.requests.indexers.account.hint')">
    <div class="flex flex-col gap-3" data-indexer-account>
      <p v-if="loading && !status" class="inline-flex items-center gap-2 text-[13px] text-muted-foreground">
        <Loader2 :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('settings.system.requests.indexers.account.loading') }}
      </p>

      <p v-else-if="error !== null" class="flex items-start gap-2 text-[13px] text-destructive" role="status">
        <TriangleAlert :size="14" class="mt-0.5 flex-none" aria-hidden="true" />
        <span>{{
          error ? t('settings.system.requests.indexers.account.failed', { error }) : t('settings.system.requests.indexers.account.failedNoReason')
        }}</span>
      </p>

      <template v-if="status">
        <div v-if="status.className" class="flex flex-wrap items-center gap-2 text-[13px]">
          <span class="text-muted-foreground">{{ t('settings.system.requests.indexers.account.className') }}</span>
          <span class="font-medium text-foreground">{{ status.className }}</span>
          <span
            v-if="vipActive && status.vipUntil"
            class="inline-flex h-5 items-center rounded-full border border-primary/40 bg-primary/10 px-2 text-xs font-medium text-primary"
          >
            {{ t('settings.system.requests.indexers.account.vipUntil', { date: formatDate(new Date(status.vipUntil), { dateStyle: 'medium' }) }) }}
          </span>
        </div>

        <div v-if="unsatisfied" class="flex flex-col gap-1.5" data-unsatisfied>
          <div class="flex items-baseline justify-between gap-3 text-[13px]">
            <span class="text-muted-foreground">{{ t('settings.system.requests.indexers.account.unsatisfied') }}</span>
            <span
              class="font-medium tabular-nums"
              :class="limitState === 'at' ? 'text-destructive' : limitState === 'near' ? 'text-warning' : 'text-foreground'"
            >
              {{
                unsatisfied.limit === null
                  ? formatNumber(unsatisfied.count)
                  : t('settings.system.requests.indexers.account.unsatisfiedOf', {
                      count: formatNumber(unsatisfied.count),
                      limit: formatNumber(unsatisfied.limit),
                    })
              }}
            </span>
          </div>
          <div
            v-if="meterShare !== null && unsatisfied.limit !== null"
            class="h-1.5 overflow-hidden rounded-full bg-muted"
            role="meter"
            :aria-label="t('settings.system.requests.indexers.account.unsatisfied')"
            :aria-valuenow="unsatisfied.count"
            aria-valuemin="0"
            :aria-valuemax="unsatisfied.limit"
          >
            <div
              class="h-full rounded-full"
              :class="limitState === 'at' ? 'bg-destructive' : limitState === 'near' ? 'bg-warning' : 'bg-success'"
              :style="{ width: `${Math.round(meterShare * 100)}%` }"
            />
          </div>
          <p v-if="limitState" class="text-xs" :class="limitState === 'at' ? 'text-destructive' : 'text-warning'">
            {{ t(`settings.system.requests.indexers.account.${limitState === 'at' ? 'atLimit' : 'nearLimit'}`) }}
          </p>
        </div>

        <dl v-if="facts.length" class="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2">
          <div v-for="fact in facts" :key="fact.key" class="rounded-md border border-border px-3 py-2">
            <dt class="text-xs text-muted-foreground">{{ fact.label }}</dt>
            <dd class="text-sm font-medium text-foreground tabular-nums">{{ fact.value }}</dd>
          </div>
        </dl>
      </template>

      <div v-if="status || error !== null" class="flex items-center gap-2">
        <Button size="sm" variant="outline" class="h-7 gap-1.5 px-2.5 text-[13px]" :disabled="loading" @click="load(props.indexerId)">
          <Loader2 v-if="loading" :size="13" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <RefreshCw v-else :size="13" aria-hidden="true" />
          {{ t('settings.system.requests.indexers.account.refresh') }}
        </Button>
        <span v-if="checkedAt" class="text-xs text-muted-foreground" :title="formatDateTime(checkedAt)">
          {{ t('settings.system.requests.indexers.account.checkedAt', { time: formatRelativeFromNow(checkedAt) }) }}
        </span>
      </div>
    </div>
  </SettingsSection>
</template>
