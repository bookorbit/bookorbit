<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Search, UserRoundPlus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { api } from '@/lib/api'

const props = defineProps<{ open: boolean; bookIds: number[] }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()
const { t } = useI18n()
const query = ref('')
const options = ref<{ userId: number; name: string; username: string }[]>([])
const selected = ref<number | null>(null)
const saving = ref(false)
let sequence = 0
let timer: ReturnType<typeof setTimeout> | undefined

async function searchUsers(search: string) {
  const current = ++sequence
  try {
    const response = await api(`/api/v1/requester-filter/assignable?search=${encodeURIComponent(search)}`)
    if (!response.ok) throw new Error('requester search failed')
    const users = (await response.json()) as typeof options.value
    if (current === sequence) options.value = users
  } catch {
    if (current === sequence) toast.error(t('book.requesterAssignment.loadFailed'))
  }
}

watch(query, (value) => {
  sequence++
  selected.value = null
  clearTimeout(timer)
  timer = setTimeout(() => void searchUsers(value), 200)
})

watch(
  () => props.open,
  (open) => {
    if (open) void searchUsers('')
    else {
      sequence++
      clearTimeout(timer)
    }
  },
  { immediate: true },
)

onUnmounted(() => {
  sequence++
  clearTimeout(timer)
})

function handleOpen(open: boolean) {
  emit('update:open', open)
}

async function handleAssign() {
  if (selected.value === null || props.bookIds.length === 0 || props.bookIds.length > 1000) return
  saving.value = true
  try {
    const response = await api('/api/v1/requester-filter/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookIds: props.bookIds, userId: selected.value }),
    })
    if (!response.ok) throw new Error('requester assignment failed')
    const result = (await response.json()) as { added: number }
    toast.success(t('book.requesterAssignment.saved', { count: result.added }))
    emit('update:open', false)
  } catch {
    toast.error(t('book.requesterAssignment.saveFailed'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Sheet :open="open" @update:open="handleOpen">
    <SheetContent side="bottom" class="max-h-[80vh] overflow-y-auto sm:inset-x-auto sm:left-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2">
      <SheetHeader>
        <SheetTitle class="flex items-center gap-2"><UserRoundPlus :size="16" />{{ t('book.requesterAssignment.title') }}</SheetTitle>
      </SheetHeader>
      <div class="space-y-4 p-4">
        <p v-if="bookIds.length > 1000" role="alert" class="text-sm text-destructive">{{ t('book.requesterAssignment.tooMany') }}</p>
        <label class="relative block">
          <Search :size="16" class="absolute top-2.5 left-3 text-muted-foreground" />
          <Input v-model="query" class="pl-9" :placeholder="t('common.search')" :aria-label="t('book.requesterAssignment.search')" />
        </label>
        <div class="max-h-64 space-y-1 overflow-y-auto" role="radiogroup" :aria-label="t('book.requesterAssignment.search')">
          <label v-for="option in options" :key="option.userId" class="flex cursor-pointer items-center gap-3 rounded-sm px-2 py-2 hover:bg-muted">
            <input v-model="selected" type="radio" name="requester" :value="option.userId" />
            <span class="min-w-0 truncate text-sm"
              >{{ option.name }} <span class="text-muted-foreground">({{ option.username }})</span></span
            >
          </label>
        </div>
        <Button :disabled="saving || selected === null || bookIds.length === 0 || bookIds.length > 1000" @click="handleAssign">
          {{ t('book.requesterAssignment.assign') }}
        </Button>
      </div>
    </SheetContent>
  </Sheet>
</template>
