<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus, RefreshCw, X } from '@lucide/vue'
import { CHANNEL_LIMITS } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import ChannelSecretInput from '../components/ChannelSecretInput.vue'
import ChannelTextButton from '../components/ChannelTextButton.vue'
import { focusField, type ChannelServiceFormEvents, type ChannelServiceFormProps, type SecretDraft } from './channel-service'
import {
  asksHeadersAgain,
  headerFault,
  keepsWebhookSecrets,
  newHeader,
  newSigningSecret,
  type WebhookDraft,
  type WebhookHeaderDraft,
} from './webhook'

const props = defineProps<ChannelServiceFormProps<WebhookDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<WebhookDraft>>()

const { t } = useI18n()

const list = useTemplateRef<HTMLElement>('list')
const adder = useTemplateRef<HTMLElement>('adder')

const URL_FIELD = 'channel-webhook-url'
const SECRET = 'channel-webhook-secret'

const readable = computed(() => props.saved?.webhook?.hasSecret === true)
/** What was saved for one address goes with it: with a new address, everything secret is entered again. */
const secretsSaved = computed(() => keepsWebhookSecrets(props.draft, props.saved))
const signingSecretKept = computed(() => secretsSaved.value && props.draft.signingSecret.keep)
const madeSecret = ref('')
/** Said at the field: a toast would lie over the buttons that are needed next. */
const secretIsNew = computed(() => madeSecret.value !== '' && props.draft.signingSecret.value === madeSecret.value)
const signingSecretHint = computed(() => {
  if (signingSecretKept.value) return t('notificationChannels.form.savedSecret')
  if (secretIsNew.value) return t('notificationChannels.form.newSecretMade')
  if (!props.saved) return t('notificationChannels.form.signingSecretNew')
  const isMissing = readable.value && !secretsSaved.value && props.draft.signingSecret.value === ''
  return t(isMissing ? 'notificationChannels.form.signingSecretAgain' : 'notificationChannels.form.signingSecretHint')
})
const headersAgain = computed(() => asksHeadersAgain(props.draft, props.saved))
/** A reader's own channel cannot reach into the home network, so it is not suggested to them. */
const exampleAddress = computed(() =>
  props.context.kind === 'personal' ? 'https://hooks.example.com/books' : 'http://homeassistant.local:8123/api/webhook/books',
)
const savedAddress = computed(() => `${props.saved?.webhook?.host ?? ''}/••••••••••••`)
const fault = computed(() => (props.problems.headers ? headerFault(props.draft, props.saved) : null))
/** When only the server finds something wrong with the headers, it does not say which one: then every value is marked. */
function isFaulty(header: WebhookHeaderDraft, part: 'name' | 'value'): boolean {
  if (!props.problems.headers) return false
  return fault.value ? fault.value.key === header.key && fault.value.part === part : part === 'value'
}
/** The line under the headers says what is wrong, or why the values are asked for again. */
function describesHeader(header: WebhookHeaderDraft): string | undefined {
  if (isFaulty(header, 'name') || isFaulty(header, 'value')) return 'channel-headers-error'
  return headersAgain.value && !props.problems.headers ? 'channel-headers-hint' : undefined
}
const problem = (field: string) => (props.problems[field] ? t(props.problems[field]) : null)

function handleUrl(url: SecretDraft) {
  emit('update:draft', { ...props.draft, url })
}
function handleKeepUrl() {
  handleUrl({ keep: true, value: '' })
  void focusField(URL_FIELD)
}
function handleSigningSecret(signingSecret: SecretDraft) {
  emit('update:draft', { ...props.draft, signingSecret })
}
function handleKeepSigningSecret() {
  handleSigningSecret({ keep: true, value: '' })
  void focusField(SECRET)
}
function handleNewSigningSecret() {
  madeSecret.value = newSigningSecret()
  handleSigningSecret({ keep: false, value: madeSecret.value })
}

function changeHeader(key: number, change: Partial<WebhookHeaderDraft>) {
  emit('update:draft', { ...props.draft, headers: props.draft.headers.map((header) => (header.key === key ? { ...header, ...change } : header)) })
}
function handleHeaderName(header: WebhookHeaderDraft, event: Event) {
  changeHeader(header.key, { name: (event.target as HTMLInputElement).value })
}
function handleHeaderValue(header: WebhookHeaderDraft, value: SecretDraft) {
  changeHeader(header.key, { value })
}
async function handleAddHeader() {
  const header = newHeader(props.draft.headers)
  emit('update:draft', { ...props.draft, headers: [...props.draft.headers, header] })
  await nextTick()
  list.value?.querySelector<HTMLElement>(`#channel-header-${header.key}-name`)?.focus()
}
async function handleRemoveHeader(header: WebhookHeaderDraft) {
  emit('update:draft', { ...props.draft, headers: props.draft.headers.filter(({ key }) => key !== header.key) })
  await nextTick()
  adder.value?.querySelector<HTMLElement>('button')?.focus()
}
function removeLabel(header: WebhookHeaderDraft): string {
  const name = header.name.trim()
  return name ? t('notificationChannels.form.removeHeader', { name }) : t('notificationChannels.form.removeNamelessHeader')
}
</script>

<template>
  <SettingsField
    :label="t('notificationChannels.form.url')"
    :input-id="URL_FIELD"
    required
    :brief="t(readable && !draft.url.keep ? 'notificationChannels.form.urlAgain' : 'notificationChannels.form.urlHint')"
    :error="problem('url')"
  >
    <template #default="{ describedBy, invalid }">
      <ChannelSecretInput
        :input-id="URL_FIELD"
        :model-value="draft.url"
        :label="t('notificationChannels.form.url')"
        :saved="readable"
        :saved-text="savedAddress"
        open
        :placeholder="exampleAddress"
        :described-by="describedBy"
        :invalid="invalid"
        @update:model-value="handleUrl"
      />
      <ChannelTextButton v-if="readable && !draft.url.keep" class="order-last" @click="handleKeepUrl">
        {{ t('notificationChannels.form.keepSaved') }}
      </ChannelTextButton>
    </template>
  </SettingsField>

  <SettingsField
    :label="t('notificationChannels.form.signingSecret')"
    :input-id="SECRET"
    required
    :brief="signingSecretHint"
    :error="problem('signingSecret')"
  >
    <template #default="{ describedBy, invalid }">
      <ChannelSecretInput
        :input-id="SECRET"
        :model-value="draft.signingSecret"
        :label="t('notificationChannels.form.signingSecret')"
        :saved="secretsSaved"
        copyable
        placeholder="whsec_"
        :described-by="describedBy"
        :invalid="invalid"
        @update:model-value="handleSigningSecret"
      />
      <div v-if="saved && !signingSecretKept" class="order-last flex flex-wrap gap-x-4 gap-y-1">
        <ChannelTextButton :icon="RefreshCw" @click="handleNewSigningSecret">{{ t('notificationChannels.form.newSecret') }}</ChannelTextButton>
        <span role="status" class="sr-only">{{ secretIsNew ? t('notificationChannels.form.newSecretMade') : '' }}</span>
        <ChannelTextButton v-if="secretsSaved" @click="handleKeepSigningSecret">{{ t('notificationChannels.form.keepSaved') }}</ChannelTextButton>
      </div>
    </template>
  </SettingsField>

  <div v-if="draft.headers.length > 0" ref="list" role="group" aria-labelledby="channel-headers-label" class="flex flex-col gap-1.5">
    <span id="channel-headers-label" class="settings-label">{{ t('notificationChannels.form.headers') }}</span>
    <div class="flex flex-col gap-3 sm:gap-2">
      <div
        v-for="header in draft.headers"
        :key="header.key"
        class="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]"
      >
        <input
          :id="`channel-header-${header.key}-name`"
          type="text"
          dir="ltr"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :maxlength="CHANNEL_LIMITS.headerNameLength"
          class="settings-control min-w-0 font-mono text-[13px]"
          :placeholder="t('notificationChannels.form.headerName')"
          :aria-label="t('notificationChannels.form.headerName')"
          :value="header.name"
          :aria-invalid="isFaulty(header, 'name') || undefined"
          :aria-describedby="describesHeader(header)"
          @input="handleHeaderName(header, $event)"
        />
        <ChannelSecretInput
          class="max-sm:order-last max-sm:col-span-full"
          :input-id="`channel-header-${header.key}-value`"
          :model-value="header.value"
          :label="header.name || t('notificationChannels.form.headerValue')"
          :aria-label="t('notificationChannels.form.headerValue')"
          :placeholder="t('notificationChannels.form.headerValue')"
          :saved="secretsSaved"
          :maxlength="CHANNEL_LIMITS.headerValueLength"
          :invalid="isFaulty(header, 'value')"
          :described-by="describesHeader(header)"
          @update:model-value="handleHeaderValue(header, $event)"
        />
        <Button
          size="icon"
          variant="ghost"
          type="button"
          class="text-muted-foreground"
          :aria-label="removeLabel(header)"
          @click="handleRemoveHeader(header)"
        >
          <X :size="15" aria-hidden="true" />
        </Button>
      </div>
    </div>
    <p v-if="problem('headers')" id="channel-headers-error" role="alert" class="text-xs text-destructive">{{ problem('headers') }}</p>
    <p v-else-if="headersAgain" id="channel-headers-hint" class="text-xs text-muted-foreground">{{ t('notificationChannels.form.headersAgain') }}</p>
  </div>

  <div v-if="draft.headers.length < CHANNEL_LIMITS.headers" ref="adder" class="flex">
    <ChannelTextButton :icon="Plus" @click="handleAddHeader">{{ t('notificationChannels.form.addHeader') }}</ChannelTextButton>
  </div>
</template>
