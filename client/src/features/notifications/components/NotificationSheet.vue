<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useElementBounding } from '@vueuse/core'
import { Bell } from '@lucide/vue'
import { DialogContent, DialogPortal } from 'reka-ui'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNotifications } from '../composables/useNotifications'
import NotificationPanel from './NotificationPanel.vue'

const props = withDefaults(
  defineProps<{
    iconRadiusClass: string
    isMobile?: boolean
    /** The sidebar element the desktop panel opens beside. */
    anchor?: HTMLElement | null
  }>(),
  { isMobile: false, anchor: null },
)
const emit = defineEmits<{ navigate: [] }>()

const { t } = useI18n()
const { visibleUnreadCount, fetchNotifications, fetchAttention } = useNotifications()

const sheetOpen = ref(false)
const { right: anchorRight, update: measureAnchor } = useElementBounding(() => props.anchor)

const panelStyle = computed(() => ({
  left: `calc(${anchorRight.value}px + var(--shell-gap))`,
  maxWidth: `calc(100vw - ${anchorRight.value}px - 2 * var(--shell-gap))`,
}))

watch(sheetOpen, (open) => {
  if (!open) return
  measureAnchor()
  void fetchNotifications(true)
  void fetchAttention()
})

/** Focus the panel itself, so opening it does not light up the first button and its tooltip. */
function handleOpenAutoFocus(event: Event) {
  event.preventDefault()
  ;(event.target as HTMLElement | null)?.focus()
}

/** Opening a notification leaves this page, so focus does not go back to the bell and reopen its tooltip. */
let leaving = false

function handleCloseAutoFocus(event: Event) {
  if (leaving) event.preventDefault()
  leaving = false
}

function handleClose() {
  sheetOpen.value = false
}

function handleNavigate() {
  leaving = true
  sheetOpen.value = false
  emit('navigate')
}
</script>

<template>
  <Tooltip>
    <Sheet v-model:open="sheetOpen">
      <TooltipTrigger as-child>
        <SheetTrigger as-child>
          <Button
            variant="ghost"
            size="icon"
            class="relative size-(--dock-control,2rem) border border-(--shell-accent-line) text-foreground transition-colors duration-150 hover:bg-(--shell-accent-wash)"
            :class="[iconRadiusClass, sheetOpen && 'border-primary bg-(--shell-accent-wash) text-primary']"
            :aria-label="t('notifications.title')"
          >
            <Bell :size="15" aria-hidden="true" />
            <span
              v-if="visibleUnreadCount > 0"
              class="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground tabular-nums leading-none"
            >
              {{ visibleUnreadCount > 99 ? '99+' : visibleUnreadCount }}
            </span>
          </Button>
        </SheetTrigger>
      </TooltipTrigger>

      <SheetContent
        v-if="isMobile"
        side="bottom"
        hide-close
        class="h-[85dvh] gap-0 rounded-t-2xl bg-card p-0 pb-[env(safe-area-inset-bottom)] focus:outline-none"
        @open-auto-focus="handleOpenAutoFocus"
        @close-auto-focus="handleCloseAutoFocus"
      >
        <span aria-hidden="true" class="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border" />
        <NotificationPanel is-mobile @close="handleClose" @navigate="handleNavigate" />
      </SheetContent>

      <!-- On desktop it docks to the sidebar the bell sits in, leaving the page undimmed. -->
      <DialogPortal v-else>
        <DialogContent
          class="fixed top-(--shell-gap) bottom-(--shell-gap) z-50 flex w-[28.125rem] flex-col overflow-hidden rounded-(--shell-radius) border border-border bg-card text-card-foreground shadow-2xl duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-left-2 focus:outline-none motion-reduce:animate-none"
          :style="panelStyle"
          @open-auto-focus="handleOpenAutoFocus"
          @close-auto-focus="handleCloseAutoFocus"
        >
          <NotificationPanel @close="handleClose" @navigate="handleNavigate" />
        </DialogContent>
      </DialogPortal>
    </Sheet>
    <TooltipContent>{{ t('notifications.title') }}</TooltipContent>
  </Tooltip>
</template>
