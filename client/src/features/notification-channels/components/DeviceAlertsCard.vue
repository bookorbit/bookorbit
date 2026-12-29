<script setup lang="ts">
import { computed, useId, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { BellRing, Loader2, Share, SquarePlus, type LucideIcon } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import type { DeviceAlertState, DeviceProblem } from '../composables/useDeviceAlerts'
import { appleTouchDevice, isMobileDevice } from '../lib/device-support'
import ChannelNotice from './ChannelNotice.vue'
import ChannelTile from './ChannelTile.vue'

/** "Alerts on this device", for as long as they are not on: the button for it, or why this browser cannot. */
const props = defineProps<{
  state: DeviceAlertState
  problem: DeviceProblem | null
  /** Where the server says BookOrbit is opened. */
  linkBase: string | null
}>()
const emit = defineEmits<{ turnOn: [] }>()

const { t } = useI18n()
const route = useRoute()
const titleId = useId()
const title = useTemplateRef<HTMLElement>('title')

const STEPS: ReadonlyArray<{ id: 'share' | 'add' | 'open'; icon: LucideIcon }> = [
  { id: 'share', icon: Share },
  { id: 'add', icon: SquarePlus },
  { id: 'open', icon: BellRing },
]

const isBusy = computed(() => props.state === 'asking' || props.state === 'turningOn')
const canTurnOn = computed(() => props.state === 'ready' || isBusy.value)

const text = computed(() => {
  const words = (key: string, params = {}) => t(`notificationChannels.services.web_push.${key}`, params)
  switch (props.state) {
    case 'ready':
      return words(isMobileDevice() ? 'hintMobile' : 'hint')
    case 'insecure':
      return words('insecure', { address: window.location.origin })
    case 'homeScreen':
      return words(`homeScreen.${appleTouchDevice() ?? 'iphone'}`)
    default:
      return words(props.state)
  }
})
/** The same page at the address where it can be turned on. */
const secureLink = computed(() =>
  props.state === 'insecure' && props.linkBase?.startsWith('https:') ? { href: props.linkBase + route.fullPath, address: props.linkBase } : null,
)

function handleTurnOn() {
  emit('turnOn')
}

defineExpose({ focus: () => title.value?.focus() })
</script>

<template>
  <section :aria-labelledby="titleId" data-testid="device-alerts">
    <div
      class="flex flex-col gap-3.5 rounded-lg border p-4 shadow-xs @lg:flex-row @lg:items-center"
      :class="canTurnOn ? 'border-primary/40 bg-primary/[0.06]' : 'border-border bg-card'"
    >
      <div class="flex min-w-0 flex-1 items-start gap-3.5">
        <ChannelTile service="web_push" :size="40" :muted="!canTurnOn" />
        <div class="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <h3 :id="titleId" ref="title" tabindex="-1" class="text-sm font-semibold text-foreground outline-none">
            {{ t('notificationChannels.services.web_push.title') }}
          </h3>
          <div role="status" class="mt-0.5">
            <p class="text-[13px] leading-[1.5] text-muted-foreground">{{ text }}</p>
            <ChannelNotice v-if="problem" :tone="problem.tone" class="mt-2.5">{{ problem.text }}</ChannelNotice>
          </div>
          <a
            v-if="secureLink"
            :href="secureLink.href"
            class="mt-1.5 inline-block rounded-sm text-[13px] leading-[1.5] font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {{ t('notificationChannels.services.web_push.openSecure', { address: secureLink.address }) }}
          </a>
        </div>
      </div>
      <!-- Not `disabled` while it is busy: a button that is loses the focus. -->
      <Button
        v-if="canTurnOn"
        size="sm"
        type="button"
        class="h-auto min-h-8 py-1.5 whitespace-normal aria-disabled:cursor-default aria-disabled:opacity-50"
        :aria-disabled="isBusy"
        @click="handleTurnOn"
      >
        <Loader2 v-if="isBusy" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <BellRing v-else :size="14" aria-hidden="true" />
        {{ t('notificationChannels.services.web_push.turnOn') }}
      </Button>
    </div>

    <ol
      v-if="state === 'homeScreen'"
      :aria-label="t('notificationChannels.services.web_push.homeScreen.steps')"
      class="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card shadow-xs"
    >
      <li v-for="(step, index) in STEPS" :key="step.id" class="flex min-h-[52px] items-center gap-3 px-3.5 py-2">
        <span
          class="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/8 text-xs font-semibold text-foreground"
          aria-hidden="true"
        >
          {{ index + 1 }}
        </span>
        <span class="min-w-0 flex-1 text-[13.5px] leading-[1.4] text-foreground">
          {{ t(`notificationChannels.services.web_push.homeScreen.${step.id}`) }}
        </span>
        <component :is="step.icon" :size="17" class="shrink-0 text-primary" aria-hidden="true" />
      </li>
    </ol>
  </section>
</template>
