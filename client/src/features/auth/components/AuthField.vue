<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowBigUp, Eye, EyeOff } from '@lucide/vue'

const props = withDefaults(
  defineProps<{
    id: string
    label: string
    autocomplete: string
    type?: 'text' | 'email' | 'password'
    required?: boolean
    minlength?: number
    maxlength?: number
    hint?: string
    invalid?: boolean
    disabled?: boolean
    describedby?: string
  }>(),
  {
    type: 'text',
    required: false,
    minlength: undefined,
    maxlength: undefined,
    hint: undefined,
    invalid: false,
    disabled: false,
    describedby: undefined,
  },
)

const model = defineModel<string>({ required: true })

const { t } = useI18n()
const input = ref<HTMLInputElement | null>(null)
const revealed = ref(false)
const capsLock = ref(false)

const isPassword = computed(() => props.type === 'password')
const inputType = computed(() => (isPassword.value && revealed.value ? 'text' : props.type))
const revealLabel = computed(() => (revealed.value ? t('auth.fields.hidePassword') : t('auth.fields.showPassword')))
const capsId = computed(() => `${props.id}-caps`)
const hintId = computed(() => `${props.id}-hint`)
const describedBy = computed(() => {
  const ids = [props.describedby, props.hint ? hintId.value : undefined, isPassword.value && capsLock.value ? capsId.value : undefined]
  return ids.filter(Boolean).join(' ') || undefined
})

function handleKey(event: KeyboardEvent) {
  if (!isPassword.value || typeof event.getModifierState !== 'function') return
  capsLock.value = event.getModifierState('CapsLock')
}

function handleBlur() {
  capsLock.value = false
}

function toggleReveal() {
  revealed.value = !revealed.value
}

function focusAndSelect() {
  input.value?.focus()
  input.value?.select()
}

defineExpose({ focusAndSelect })
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div class="relative">
      <input
        :id="id"
        ref="input"
        v-model="model"
        :type="inputType"
        :autocomplete="autocomplete"
        :required="required"
        :minlength="minlength"
        :maxlength="maxlength"
        :disabled="disabled"
        :aria-invalid="invalid || undefined"
        :aria-describedby="describedBy"
        spellcheck="false"
        autocapitalize="none"
        @keydown="handleKey"
        @keyup="handleKey"
        @blur="handleBlur"
        class="h-[2.625rem] w-full rounded-lg border border-foreground/20 bg-background/60 px-3 text-base text-foreground outline-none transition-[border-color,box-shadow] duration-150 hover:border-foreground/35 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60 aria-invalid:border-destructive aria-invalid:ring-destructive/30"
        :class="{ 'pe-11': isPassword }"
      />
      <button
        v-if="isPassword"
        type="button"
        class="absolute end-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:text-primary"
        :aria-label="revealLabel"
        :aria-pressed="revealed"
        :aria-controls="id"
        :disabled="disabled"
        @click="toggleReveal"
      >
        <EyeOff v-if="revealed" :size="16" aria-hidden="true" />
        <Eye v-else :size="16" aria-hidden="true" />
      </button>
    </div>
    <!-- Shown above the input but after it in the page, so Tab goes from field to field before any link beside a label. -->
    <div class="order-first flex items-baseline justify-between gap-3">
      <label :for="id" class="text-[0.8125rem] font-medium text-foreground">{{ label }}</label>
      <slot name="aside" />
    </div>
    <p v-if="isPassword" :id="capsId" class="text-xs leading-4 text-muted-foreground empty:-mt-1.5" aria-live="polite">
      <span v-if="capsLock" class="inline-flex items-center gap-1.5">
        <ArrowBigUp :size="14" class="shrink-0 text-(--score-orange)" aria-hidden="true" />
        {{ t('auth.fields.capsLockOn') }}
      </span>
    </p>
    <p v-if="hint" :id="hintId" class="text-xs leading-4 text-muted-foreground">{{ hint }}</p>
  </div>
</template>
