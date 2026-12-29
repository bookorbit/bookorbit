<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Mail } from '@lucide/vue'
import { CHANNEL_LIMITS, type ChannelMailServer } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ChipInput from '@/components/ui/ChipInput.vue'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import { errorMessage } from '@/lib/api-json'
import { listMailServers } from '../api/email-channels'
import ChannelNotice from '../components/ChannelNotice.vue'
import type { ChannelServiceFormEvents, ChannelServiceFormProps } from './channel-service'
import { isEmailAddress, type EmailDraft } from './email'

const props = defineProps<ChannelServiceFormProps<EmailDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<EmailDraft>>()

const { t } = useI18n()

const SERVER = 'channel-email-server'
const ADDRESSES = 'channel-email-addresses'

/** Null until they are here. */
const servers = ref<ChannelMailServer[] | null>(null)
const failure = ref<string | null>(null)
const addresses = useTemplateRef<InstanceType<typeof ChipInput>>('addresses')

const placeholder = computed(() =>
  t(servers.value ? 'notificationChannels.services.email.chooseServer' : 'notificationChannels.services.email.loadingServers'),
)
const nameOf = ({ name, isSystem }: ChannelMailServer) => (isSystem ? t('notificationChannels.services.email.own', { name }) : name)

const serverProblem = computed(() => (props.problems.mailServerId ? t(props.problems.mailServerId) : failure.value))
const addressesProblem = computed(() => {
  const key = props.problems.addresses
  if (!key) return null
  // With ten of them it helps to say which.
  const wrong = props.draft.addresses.find((address) => !isEmailAddress(address))
  return wrong ? t('notificationChannels.form.problems.addressesInvalidNamed', { address: wrong }) : t(key)
})

async function load() {
  failure.value = null
  try {
    const found = await listMailServers()
    servers.value = found
    const { mailServerId } = props.draft
    if (found.some(({ id }) => id === mailServerId)) return
    // The one that was saved is gone, so it has to be picked again. A new channel starts with the one everybody would pick.
    const usual = mailServerId === null ? (found.find(({ isSystem }) => isSystem) ?? (found.length === 1 ? found[0] : undefined)) : undefined
    if ((usual?.id ?? null) !== mailServerId) emit('settle', { ...props.draft, mailServerId: usual?.id ?? null })
  } catch (reason) {
    failure.value = errorMessage(reason, 'notificationChannels.failures.mailServers')
  }
}
onMounted(load)

function handleServer(event: Event) {
  emit('update:draft', { ...props.draft, mailServerId: Number((event.target as HTMLSelectElement).value) })
}
function handleAddresses(next: string[]) {
  emit('update:draft', { ...props.draft, addresses: next })
}
/** An address that was typed is meant, also without Enter. */
function handleLeave() {
  addresses.value?.commitPending()
}
/** The same one twice is no second mail. */
function normalize(value: string): string | null {
  const address = value.replace(/^mailto:/i, '')
  return props.draft.addresses.some((known) => known.toLowerCase() === address.toLowerCase()) ? null : address
}
</script>

<template>
  <ChannelNotice v-if="servers?.length === 0" tone="warn">
    {{ t('notificationChannels.services.email.noServer') }}
    <RouterLink
      :to="{ name: 'settings-email' }"
      class="rounded-xs font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >{{ t('notificationChannels.services.email.openSettings') }}</RouterLink
    >
  </ChannelNotice>
  <SettingsField
    v-else
    :label="t('notificationChannels.services.email.server')"
    :input-id="SERVER"
    required
    :brief="t('notificationChannels.services.email.serverHint')"
    :error="serverProblem"
  >
    <template #default="{ describedBy, invalid }">
      <div class="flex gap-2">
        <div class="relative min-w-0 flex-1">
          <Mail :size="15" class="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <select
            :id="SERVER"
            class="settings-control cursor-pointer appearance-none truncate ps-9 pe-9"
            :value="servers ? (draft.mailServerId ?? '') : ''"
            :disabled="servers === null"
            :aria-describedby="describedBy"
            :aria-invalid="invalid || undefined"
            @change="handleServer"
          >
            <option v-if="servers === null || draft.mailServerId === null" value="" disabled>{{ placeholder }}</option>
            <option v-for="server in servers ?? []" :key="server.id" :value="server.id">{{ nameOf(server) }}</option>
          </select>
          <ChevronDown :size="15" class="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        </div>
        <Button v-if="failure" size="sm" variant="outline" type="button" class="h-9 shrink-0" @click="load">{{ t('common.retry') }}</Button>
      </div>
    </template>
  </SettingsField>

  <SettingsField
    :label="t('notificationChannels.services.email.sendTo')"
    :input-id="ADDRESSES"
    required
    :brief="t('notificationChannels.services.email.sendToHint', { count: CHANNEL_LIMITS.emailAddresses })"
    :error="addressesProblem"
  >
    <template #default="{ describedBy, invalid }">
      <ChipInput
        ref="addresses"
        dir="ltr"
        :input-id="ADDRESSES"
        :model-value="draft.addresses"
        :normalize="normalize"
        control-class="font-mono"
        :described-by="describedBy"
        :invalid="invalid"
        @update:model-value="handleAddresses"
        @focusout="handleLeave"
      />
    </template>
  </SettingsField>
</template>
