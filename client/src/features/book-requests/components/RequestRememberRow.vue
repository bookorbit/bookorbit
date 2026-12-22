<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pin } from '@lucide/vue'
import type { RequestForm } from '../composables/useRequestForm'

/** Offered only after the library or the format was chosen by hand, right where the choice was made. */
const props = defineProps<{ form: RequestForm }>()
const { t } = useI18n()
const library = computed(() => props.form.destination.value?.name ?? '')

function remember() {
  void props.form.remember()
}
function undo() {
  void props.form.undoRemember()
}
</script>

<template>
  <div v-if="form.justRemembered.value" role="status" class="flex h-8 min-w-0 items-center gap-[7px] text-[13px] text-muted-foreground">
    <Pin class="size-3.5 shrink-0 fill-current text-primary" aria-hidden="true" />
    <span class="min-w-0 flex-1 truncate">{{ t('bookRequests.setup.remembered', { library }) }}</span>
    <button
      type="button"
      class="h-7 shrink-0 rounded-full px-2.5 text-xs font-medium text-foreground outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
      :disabled="form.savingSetup.value"
      @click="undo"
    >
      {{ t('common.undo') }}
    </button>
  </div>
  <button
    v-else-if="form.offersRemember.value"
    type="button"
    class="inline-flex h-8 max-w-full min-w-0 items-center gap-[7px] rounded-lg text-[13px] font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    :disabled="form.savingSetup.value"
    @click="remember"
  >
    <Pin class="size-3.5 shrink-0" aria-hidden="true" />
    <span class="truncate">{{ t('bookRequests.setup.remember', { library }) }}</span>
  </button>
</template>
