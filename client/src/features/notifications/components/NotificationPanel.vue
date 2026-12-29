<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { CheckCheck, Ellipsis, Inbox, RefreshCw, Settings, X } from '@lucide/vue'
import type { NotificationItem } from '@bookorbit/types'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import AuthorEnrichmentReportModal from '@/features/book-metadata-fetch/components/AuthorEnrichmentReportModal.vue'
import { useNotifications } from '../composables/useNotifications'
import NotificationCard from './NotificationCard.vue'
import NotificationItemRow from './NotificationItem.vue'

withDefaults(defineProps<{ isMobile?: boolean }>(), { isMobile: false })
const emit = defineEmits<{ close: []; navigate: [] }>()

/** A long backlog of problems must not push everything else out of reach. */
const NEEDS_PREVIEW = 5
const HEADER_BUTTON =
  'grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40'
const OUTLINE_BUTTON =
  'cursor-pointer rounded-lg border border-primary/45 px-3 py-1.5 text-[12.5px] font-semibold text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const DAY_GROUPS = ['today', 'yesterday', 'earlier'] as const

const { t } = useI18n()
const router = useRouter()
const {
  total,
  unreadCount,
  loading,
  hasMore,
  loadFailed,
  needsYou,
  others,
  visibleUnreadCount,
  pendingClear,
  fetchNotifications,
  fetchAttention,
  markAsRead,
  markAllAsRead,
  dismiss,
  requestClear,
  undoClear,
} = useNotifications()

const showAuthorReport = ref(false)
const notificationList = ref<HTMLElement | null>(null)
const showAllNeeds = ref(false)
const shownNeeds = computed(() => (showAllNeeds.value ? needsYou.value : needsYou.value.slice(0, NEEDS_PREVIEW)))
const hasHiddenNeeds = computed(() => needsYou.value.length > NEEDS_PREVIEW)
const isEmpty = computed(() => needsYou.value.length === 0 && others.value.length === 0)
const canClearRead = computed(() => others.value.some((item) => item.read) || total.value > unreadCount.value)
const undoable = computed(() => pendingClear.value !== null && !pendingClear.value.committing)
const undoMessage = computed(() => (pendingClear.value?.scope === 'read' ? t('notifications.clearedRead') : t('notifications.clearedAll')))

function dayGroup(updatedAt: string): (typeof DAY_GROUPS)[number] {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const at = Date.parse(updatedAt)
  if (at >= start.getTime()) return 'today'
  start.setDate(start.getDate() - 1)
  return at >= start.getTime() ? 'yesterday' : 'earlier'
}

const groups = computed(() => {
  const byDay: Record<(typeof DAY_GROUPS)[number], NotificationItem[]> = { today: [], yesterday: [], earlier: [] }
  for (const item of others.value) byDay[dayGroup(item.updatedAt)].push(item)
  return DAY_GROUPS.map((id) => ({ id, items: byDay[id] })).filter((group) => group.items.length > 0)
})

function handleOpenAuthorReport() {
  // Reading a warning removes its card, so give the dialog a stable place to return focus.
  notificationList.value?.focus({ preventScroll: true })
  showAuthorReport.value = true
}

function handleCloseAuthorReport() {
  showAuthorReport.value = false
}

function handleRead(id: number) {
  void markAsRead(id)
}

function handleDismiss(id: number) {
  void dismiss(id)
}

function handleMarkAllRead() {
  void markAllAsRead()
}

function handleClearRead() {
  void requestClear('read')
}

function handleClearAll() {
  void requestClear('all')
}

function handleUndo() {
  undoClear()
}

function handleRetry() {
  void fetchNotifications(true)
  void fetchAttention()
}

function handleLoadMore() {
  void fetchNotifications()
}

function handleToggleNeeds() {
  showAllNeeds.value = !showAllNeeds.value
}

function handlePreferences() {
  void router.push({ name: 'settings-notifications' })
  emit('navigate')
}

function handleNavigate() {
  emit('navigate')
}

function handleClose() {
  emit('close')
}
</script>

<template>
  <SheetHeader class="h-13 shrink-0 flex-row items-center gap-2 border-b border-border py-0 ps-4 pe-2.5">
    <SheetTitle class="truncate text-[14.5px]">{{ t('notifications.title') }}</SheetTitle>
    <SheetDescription class="sr-only">{{ t('notifications.description') }}</SheetDescription>
    <span v-if="visibleUnreadCount > 0" class="shrink-0 rounded-full bg-primary/16 px-2 text-[11px] font-semibold text-primary">
      {{ t('notifications.newCount', { count: visibleUnreadCount }) }}
    </span>

    <div class="ms-auto flex gap-0.5">
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            :class="HEADER_BUTTON"
            :aria-label="t('notifications.markAllRead')"
            :disabled="visibleUnreadCount === 0"
            @click="handleMarkAllRead"
          >
            <CheckCheck :size="16" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{{ t('notifications.markAllRead') }}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger as-child>
          <button type="button" :class="HEADER_BUTTON" :aria-label="t('notifications.preferencesLink')" @click="handlePreferences">
            <Settings :size="16" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{{ t('notifications.preferencesLink') }}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <DropdownMenu>
          <TooltipTrigger as-child>
            <DropdownMenuTrigger as-child>
              <button type="button" :class="HEADER_BUTTON" :aria-label="t('notifications.moreActions')" :disabled="isEmpty">
                <Ellipsis :size="16" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <DropdownMenuContent align="end" class="w-44">
            <DropdownMenuItem :disabled="!canClearRead" @click="handleClearRead">{{ t('notifications.clearRead') }}</DropdownMenuItem>
            <DropdownMenuItem class="text-destructive focus:text-destructive" @click="handleClearAll">
              {{ t('notifications.clearAll') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <TooltipContent>{{ t('notifications.moreActions') }}</TooltipContent>
      </Tooltip>

      <button v-if="isMobile" type="button" :class="HEADER_BUTTON" :aria-label="t('common.close')" @click="handleClose">
        <X :size="16" aria-hidden="true" />
      </button>
    </div>
  </SheetHeader>

  <div
    ref="notificationList"
    role="region"
    :aria-label="t('notifications.title')"
    tabindex="-1"
    class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
  >
    <div v-if="isEmpty && loading" role="status" class="flex justify-center py-16">
      <span class="size-6 animate-spin rounded-full border-2 border-primary border-t-transparent motion-reduce:animate-none" />
      <span class="sr-only">{{ t('common.loading') }}</span>
    </div>

    <div v-else-if="isEmpty && loadFailed" role="alert" class="flex flex-col items-center gap-2 px-8 py-16 text-center">
      <RefreshCw :size="24" class="text-muted-foreground" aria-hidden="true" />
      <p class="text-sm font-semibold text-foreground">{{ t('notifications.failedTitle') }}</p>
      <p class="text-[12.5px] text-muted-foreground">{{ t('notifications.failedHint') }}</p>
      <button type="button" class="mt-2" :class="OUTLINE_BUTTON" @click="handleRetry">{{ t('common.retry') }}</button>
    </div>

    <div v-else-if="isEmpty && !hasMore" class="flex flex-col items-center gap-2 px-8 py-16 text-center">
      <Inbox :size="24" class="text-muted-foreground" aria-hidden="true" />
      <p class="text-sm font-semibold text-foreground">{{ t('notifications.emptyTitle') }}</p>
      <p class="text-[12.5px] text-muted-foreground">{{ t('notifications.emptyHint') }}</p>
      <button type="button" class="mt-2" :class="OUTLINE_BUTTON" @click="handlePreferences">{{ t('notifications.preferencesLink') }}</button>
    </div>

    <template v-else>
      <section v-if="needsYou.length > 0" aria-labelledby="notifications-needs-you">
        <h3 id="notifications-needs-you" class="px-4 pb-1.5 pt-3 text-[11px] font-bold uppercase tracking-wider text-foreground">
          {{ t('notifications.needsYou') }}
          <span class="ms-1 tabular-nums text-warning">{{ needsYou.length }}</span>
        </h3>
        <ul class="flex flex-col gap-2 px-2.5">
          <li v-for="item in shownNeeds" :key="item.id">
            <NotificationCard
              :notification="item"
              @read="handleRead"
              @dismiss="handleDismiss"
              @navigate="handleNavigate"
              @open-author-report="handleOpenAuthorReport"
            />
          </li>
        </ul>
        <button
          v-if="hasHiddenNeeds"
          type="button"
          class="mx-2.5 mt-1.5 cursor-pointer rounded-md px-2 py-1 text-[12.5px] font-semibold text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :aria-expanded="showAllNeeds"
          @click="handleToggleNeeds"
        >
          {{ showAllNeeds ? t('notifications.showFewer') : t('notifications.showAll', { count: needsYou.length }) }}
        </button>
      </section>

      <section v-for="group in groups" :key="group.id" :aria-labelledby="`notifications-${group.id}`">
        <h3 :id="`notifications-${group.id}`" class="px-4 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
          {{ t(`notifications.days.${group.id}`) }}
        </h3>
        <ul>
          <li v-for="item in group.items" :key="item.id">
            <NotificationItemRow
              :notification="item"
              @read="handleRead"
              @dismiss="handleDismiss"
              @navigate="handleNavigate"
              @open-author-report="handleOpenAuthorReport"
            />
          </li>
        </ul>
      </section>

      <div v-if="loadFailed" role="alert" class="flex items-center justify-center gap-2 px-4 py-3">
        <span class="text-[12.5px] text-muted-foreground">{{ t('notifications.failedTitle') }}</span>
        <button type="button" :class="OUTLINE_BUTTON" @click="handleRetry">{{ t('common.retry') }}</button>
      </div>
      <div v-else-if="hasMore" class="px-4 pt-3">
        <button type="button" class="w-full disabled:opacity-60" :class="OUTLINE_BUTTON" :disabled="loading" @click="handleLoadMore">
          {{ loading ? t('common.loading') : t('notifications.loadMore') }}
        </button>
      </div>
    </template>
  </div>

  <div role="status" class="shrink-0">
    <div v-if="undoable" class="flex items-center gap-3 border-t border-border py-2.5 ps-4 pe-2.5">
      <span class="min-w-0 flex-1 text-[12.5px] text-foreground">{{ undoMessage }}</span>
      <button type="button" :class="OUTLINE_BUTTON" @click="handleUndo">{{ t('common.undo') }}</button>
    </div>
  </div>

  <AuthorEnrichmentReportModal v-if="showAuthorReport" @close="handleCloseAuthorReport" />
</template>
