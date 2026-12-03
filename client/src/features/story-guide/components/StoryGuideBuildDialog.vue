<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { Loader2 } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'

import { Button } from '@/components/ui/button'
import { useStoryGuideStatus } from '../composables/useStoryGuideStatus'
import type { StoryGuideBuildRequest } from '../composables/useStoryGuideBuildRequest'
import { storyGuideBuildView } from '../lib/story-guide-build-view'

const props = defineProps<{ request: StoryGuideBuildRequest }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const router = useRouter()

const { status, presentation, pending, answered, perform, reload } = useStoryGuideStatus(() => props.request.bookId)

const buildInstead = ref(false)
const view = computed(() =>
  storyGuideBuildView({
    answered: answered.value,
    status: status.value,
    presentation: presentation.value,
    buildInstead: buildInstead.value,
  }),
)
const bookTitle = computed(() => props.request.title?.trim() || t('book.untitled'))
const busy = computed(() => pending.value !== null)
const asking = computed(() => view.value.kind === 'loading' || view.value.kind === 'confirm' || view.value.kind === 'offer')

const title = computed(() => {
  switch (view.value.kind) {
    case 'loading':
    case 'confirm':
      return t('book.detail.storyGuide.confirm.buildTitle')
    case 'offer':
      return t('book.storyGuideBuild.offerTitle')
    case 'refused':
      return t('book.storyGuideBuild.cannotTitle')
    default:
      return t('book.detail.storyGuide.title')
  }
})

const message = computed(() => {
  switch (view.value.kind) {
    case 'loading':
      return t('book.detail.storyGuide.checking')
    case 'confirm':
      return t('book.detail.storyGuide.confirm.buildBody')
    case 'refused':
    case 'offer':
      return view.value.sentence
    case 'building':
      return t('book.storyGuideBuild.alreadyBuilding')
    case 'built':
      return t('book.storyGuideBuild.alreadyBuilt')
    case 'unavailable':
      return t('book.storyGuideBuild.unavailable')
    case 'failed':
      return t('book.detail.storyGuide.failed.load')
  }
  return ''
})

/** The status line under the message: the estimate, where a build is, or when the guide was built. */
const detail = computed(() => {
  switch (view.value.kind) {
    case 'confirm':
      return view.value.estimate
    case 'building':
      return view.value.line
    case 'built':
      return view.value.improved ? t('book.detail.storyGuide.updateAvailable') : view.value.line
    default:
      return null
  }
})

const showsOpenBook = computed(() => view.value.kind === 'building' || view.value.kind === 'built')

function handleOpenAutoFocus(event: Event) {
  const content = event.target instanceof HTMLElement ? event.target : null
  if (!content) return
  event.preventDefault()
  ;(content.querySelector<HTMLElement>('[data-choice="cancel"]') ?? content).focus()
}

function handleCloseAutoFocus(event: Event) {
  const opener = props.request.opener
  if (!opener?.isConnected) return
  event.preventDefault()
  opener.focus()
}

function handleOpenChange(open: boolean) {
  if (!open && !busy.value) emit('close')
}

function handleCancel() {
  if (!busy.value) emit('close')
}

async function handleBuild() {
  if (view.value.kind !== 'confirm' || busy.value) return
  await perform('build')
  // A refusal found only once the book was read stays open and says why; a queued build is done here.
  if (status.value?.job) {
    toast.success(t('book.storyGuideBuild.queued', { title: bookTitle.value }))
    emit('close')
  }
}

function handleBuildInstead() {
  buildInstead.value = true
}

async function handleUseOffer() {
  if (view.value.kind !== 'offer' || busy.value) return
  await perform('useOffer')
  if (status.value?.guide) {
    toast.success(t('book.storyGuideBuild.offerUsed', { title: bookTitle.value }))
    emit('close')
  }
}

function handleOpenBook() {
  void router.push({ name: 'book-detail', params: { bookId: props.request.bookId } })
  emit('close')
}

function handleRetry() {
  void reload()
}

function handleSettingsLink() {
  emit('close')
}
</script>

<template>
  <DialogRoot :open="true" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        aria-modal="true"
        data-testid="story-guide-build-dialog"
        class="fixed left-1/2 top-1/2 z-[70] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @open-auto-focus="handleOpenAutoFocus"
        @close-auto-focus="handleCloseAutoFocus"
      >
        <DialogTitle class="text-lg font-semibold text-foreground">{{ title }}</DialogTitle>
        <p class="mt-0.5 truncate text-sm font-medium text-foreground" data-testid="story-guide-build-book">{{ bookTitle }}</p>
        <div class="mt-3" aria-live="polite">
          <DialogDescription class="flex items-start gap-2 text-sm text-muted-foreground" data-testid="story-guide-build-message">
            <Loader2 v-if="view.kind === 'loading'" class="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span>{{ message }}</span>
          </DialogDescription>
          <p v-if="detail" class="mt-2 text-sm tabular-nums text-foreground" data-testid="story-guide-build-detail">{{ detail }}</p>
          <p v-if="view.kind === 'refused' && view.settingsHint" class="mt-2 text-sm" data-testid="story-guide-build-settings">
            <RouterLink
              :to="{ name: 'settings-admin-ai' }"
              class="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              @click="handleSettingsLink"
            >
              {{ t('book.detail.storyGuide.settingsHint') }}
            </RouterLink>
          </p>
        </div>
        <div class="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" data-choice="cancel" :disabled="busy" @click="handleCancel">
            {{ asking ? t('common.cancel') : t('common.close') }}
          </Button>
          <template v-if="view.kind === 'offer'">
            <Button v-if="view.canBuild" variant="outline" :disabled="busy" data-choice="build-instead" @click="handleBuildInstead">
              {{ t('book.storyGuideBuild.buildInstead') }}
            </Button>
            <Button :disabled="busy" data-choice="use-offer" @click="handleUseOffer">
              <Loader2 v-if="pending === 'useOffer'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ t('book.detail.storyGuide.offer.use') }}
            </Button>
          </template>
          <Button v-else-if="asking" :disabled="view.kind !== 'confirm' || busy" data-choice="build" @click="handleBuild">
            <Loader2 v-if="pending === 'build'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {{ t('book.detail.storyGuide.confirm.buildAction') }}
          </Button>
          <Button v-else-if="showsOpenBook" data-choice="open-book" @click="handleOpenBook">
            {{ t('book.storyGuideBuild.openBook') }}
          </Button>
          <Button v-else-if="view.kind === 'failed'" data-choice="retry" @click="handleRetry">
            {{ t('book.detail.storyGuide.actions.retry') }}
          </Button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
