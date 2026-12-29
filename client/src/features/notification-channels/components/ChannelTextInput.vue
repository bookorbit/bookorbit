<script setup lang="ts">
/** A field for what a program reads, such as an address: typed as it is, whichever way the page is written. */
withDefaults(
  defineProps<{
    modelValue: string
    inputId: string
    type?: 'text' | 'url' | 'email'
    placeholder?: string
    maxlength?: number
    readonly?: boolean
    describedBy?: string
    invalid?: boolean
  }>(),
  { type: 'text', placeholder: undefined, maxlength: undefined, readonly: false, describedBy: undefined, invalid: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

function handleInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}
</script>

<template>
  <input
    :id="inputId"
    :type="type"
    :inputmode="type"
    dir="ltr"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    class="settings-control min-w-0 font-mono text-[13px]"
    :class="readonly ? 'text-muted-foreground' : ''"
    :value="modelValue"
    :placeholder="placeholder"
    :maxlength="maxlength"
    :readonly="readonly"
    :aria-describedby="describedBy"
    :aria-invalid="invalid || undefined"
    @input="handleInput"
  />
</template>
