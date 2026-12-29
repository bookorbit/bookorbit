<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useDiscoveryAccess } from '@/features/discover/composables/useDiscovery'
import { usePublicDemo } from '@/composables/usePublicDemo'
import { useI18n } from 'vue-i18n'
import { AlertTriangle, Loader2, RefreshCw, Settings2, Sparkles } from '@lucide/vue'
import { SCROLLER_TYPE } from '@bookorbit/types'

import { useAuth } from '@/features/auth/composables/useAuth'
import { useCollections } from '@/features/collection/composables/useCollections'
import { getDashboardGreetingLabel } from '@/features/dashboard/lib/greeting'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import DashboardBoard from '@/features/dashboard/components/DashboardBoard.vue'
import DashboardWelcome from '@/features/dashboard/components/DashboardWelcome.vue'
import { useDashboardConfig } from '@/features/dashboard/composables/useDashboardConfig'
import { useOnboardingTour } from '@/features/onboarding/composables/useOnboardingTour'
import { useSmartScopes } from '@/features/smart-scope/composables/useSmartScopes'

const props = defineProps<{ returningFromPdf?: boolean }>()
const { publicDemo } = usePublicDemo()
const { t } = useI18n()
const discoveryEnabled = useDiscoveryAccess('dashboard')
const { hasPermission } = usePermissions()
const { user } = useAuth()
const { libraries, loading: librariesLoading, loaded: librariesLoaded, error: librariesError, fetchLibraries } = useLibraries()
const { scrollers, reconcileListShelves } = useDashboardConfig()
const { maybeStartTour } = useOnboardingTour()
const { smartScopes, loaded: smartScopesLoaded, fetchSmartScopes } = useSmartScopes()
const { collections, loaded: collectionsLoaded, fetchCollections } = useCollections()

const arranging = ref(false)
const customizeButton = useTemplateRef<HTMLButtonElement>('customizeButton')
const dashboardRevision = ref(0)
const now = ref(new Date())
let tourTimer: number | undefined
let greetingTimer: number | null = null

const libraryState = computed(() => {
  if (librariesLoaded.value) return libraries.value.length === 0 ? 'empty' : 'ready'
  if (librariesError.value) return 'error'
  return 'loading'
})

const greetingText = computed(() => t(`views.dashboard.greeting.${getDashboardGreetingLabel(now.value, user.value?.settings?.timezone)}`))
const greetingName = computed(() => {
  const fullName = user.value?.name?.trim()
  if (fullName) return fullName.split(/\s+/)[0] ?? fullName
  return user.value?.username?.trim() || t('views.dashboard.greeting.fallbackName')
})

watch(
  [smartScopesLoaded, smartScopes, scrollers],
  ([isLoaded, allSmartScopes]) => {
    if (isLoaded) reconcileListShelves(SCROLLER_TYPE.SMART_SCOPE, allSmartScopes)
  },
  { immediate: true },
)

watch(
  [collectionsLoaded, collections, scrollers],
  ([isLoaded, allCollections]) => {
    if (isLoaded) reconcileListShelves(SCROLLER_TYPE.COLLECTION, allCollections)
  },
  { immediate: true },
)

function handleRetryLibraries() {
  void fetchLibraries()
}

function handleCustomize() {
  arranging.value = true
}

// The button is away while the page is arranged, and the one that ended it goes with the tray.
watch(arranging, async (isArranging) => {
  if (isArranging) return
  await nextTick()
  customizeButton.value?.focus({ preventScroll: true })
})

/** The cards ask for their books once, so a new choice of libraries starts them over. */
function handleRestart() {
  dashboardRevision.value += 1
}

onMounted(() => {
  void fetchLibraries()
  void fetchSmartScopes()
  void fetchCollections()
  greetingTimer = window.setInterval(() => {
    now.value = new Date()
  }, 60_000)
  if (!props.returningFromPdf) tourTimer = window.setTimeout(maybeStartTour, 500)
})

onUnmounted(() => {
  window.clearTimeout(tourTimer)
  if (greetingTimer !== null) {
    window.clearInterval(greetingTimer)
    greetingTimer = null
  }
})
</script>

<template>
  <div>
    <main class="relative flex-none">
      <p v-if="publicDemo" class="px-4 py-2 text-sm text-muted-foreground" role="status">{{ t('auth.magicLink.demoNotice') }}</p>
      <!-- Scrollers / Welcome -->
      <div class="space-y-3.5 pb-8 pt-2 sm:space-y-4.5 sm:pr-2">
        <PageTitleRow
          :class="{ 'animate-fade-up': !props.returningFromPdf }"
          style="animation-delay: 40ms"
          :eyebrow="t('components.sidebar.dashboard')"
          :icon="Sparkles"
        >
          <template #title>
            <span class="block truncate text-[19px] leading-[25px] font-bold tracking-[-0.015em] text-foreground sm:text-[22px] sm:leading-[27px]">
              {{ greetingText }}<span class="ms-1.5 text-primary">{{ greetingName }}</span>
            </span>
          </template>
          <template v-if="libraryState === 'ready' && !arranging" #actions>
            <!-- Icon-only below sm so the greeting keeps its width; the label stays available to assistive tech. -->
            <button
              ref="customizeButton"
              type="button"
              :aria-label="t('views.dashboard.customize')"
              class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-input px-3 text-[13px] font-medium whitespace-nowrap text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:px-2"
              @click="handleCustomize"
            >
              <Settings2 :size="14" class="text-muted-foreground" aria-hidden="true" />
              <span class="hidden sm:inline">{{ t('views.dashboard.customize') }}</span>
            </button>
          </template>
        </PageTitleRow>
        <div v-if="libraryState === 'loading'" role="status" class="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 :size="18" class="animate-spin" aria-hidden="true" />
          <span>{{ t('common.loading') }}</span>
        </div>
        <div
          v-else-if="libraryState === 'error'"
          role="alert"
          class="mx-auto flex max-w-md flex-col items-center rounded-2xl border border-destructive/30 bg-card/30 px-8 py-12 text-center shadow-sm"
        >
          <AlertTriangle :size="28" class="mb-4 text-destructive" aria-hidden="true" />
          <h2 class="text-lg font-semibold text-foreground">{{ t('dashboard.libraryLoad.errorTitle') }}</h2>
          <p class="mt-2 text-sm leading-relaxed text-muted-foreground">{{ t('dashboard.libraryLoad.errorDescription') }}</p>
          <button
            type="button"
            class="mt-6 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
            :disabled="librariesLoading"
            @click="handleRetryLibraries"
          >
            <RefreshCw :size="15" aria-hidden="true" />
            {{ t('common.retry') }}
          </button>
        </div>
        <DashboardWelcome v-else-if="libraryState === 'empty'" :can-create="hasPermission('manage_libraries')" />
        <DashboardBoard
          v-else
          :discovery-enabled="discoveryEnabled"
          :skip-arrival="props.returningFromPdf"
          :key="dashboardRevision"
          v-model:arranging="arranging"
          @restart="handleRestart"
        />
      </div>
    </main>
  </div>
</template>
