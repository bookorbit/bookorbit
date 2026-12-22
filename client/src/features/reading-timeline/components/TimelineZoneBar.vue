<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Globe, X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '@/lib/api'
import { useAuth } from '@/features/auth/composables/useAuth'
import { zoneCity } from '../lib/timeline-format'

/** Shown while the account has no time zone, so its days are counted in UTC. */
const props = defineProps<{ browserZone: string }>()
const emit = defineEmits<{ saved: []; dismiss: [] }>()

const { t } = useI18n()
const { me } = useAuth()

const saving = ref(false)
const city = computed(() => zoneCity(props.browserZone))

async function handleAccept() {
  if (saving.value) return
  saving.value = true
  try {
    const res = await api('/api/v1/users/me/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { timezone: props.browserZone } }),
    })
    if (!res.ok) throw new Error(String(res.status))
  } catch {
    toast.error(t('readingTimeline.zone.failed'))
    saving.value = false
    return
  }
  // The zone is saved by now: the account's copy in this tab only follows it.
  await me().catch(() => undefined)
  saving.value = false
  emit('saved')
}

function handleDismiss() {
  emit('dismiss')
}
</script>

<template>
  <section
    class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2.5 rounded-xl border border-border bg-card px-3 py-[11px] md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-center md:py-[9px] md:ps-3.5 md:pe-2.5"
    :aria-label="t('readingTimeline.zone.title')"
  >
    <Globe class="size-4 text-primary max-md:mt-0.5" aria-hidden="true" />
    <p class="text-[12.5px] leading-[17px] text-muted-foreground">
      <b class="font-semibold text-foreground">{{ t('readingTimeline.zone.title') }}</b>
      {{ t('readingTimeline.zone.body', { city }) }}
    </p>
    <span class="flex items-center justify-between gap-1 max-md:col-start-2">
      <button
        type="button"
        class="inline-flex h-[30px] items-center rounded-md bg-primary px-3 text-[12.5px] font-semibold whitespace-nowrap text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
        :disabled="saving"
        @click="handleAccept"
      >
        {{ t('readingTimeline.zone.use', { city }) }}
      </button>
      <button
        type="button"
        class="grid size-[30px] place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        :aria-label="t('readingTimeline.zone.dismiss')"
        @click="handleDismiss"
      >
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </span>
  </section>
</template>
