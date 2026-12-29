<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronDown, ChevronLeft, ChevronRight } from '@lucide/vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { formatNumber } from '@/i18n/formatters'
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from '../lib/address'
import { pageItems } from '../lib/pages'

const props = defineProps<{
  text: string
  page: number
  pageSize: number
  total: number
  /** Left out where there is no room for it. */
  sizes?: boolean
}>()
const emit = defineEmits<{ page: [page: number]; size: [size: number] }>()

const { t } = useI18n()

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
const items = computed(() => pageItems(props.page, pages.value).map((item, index) => ({ key: item === 'gap' ? `gap-${index}` : item, item })))
/** With one page either way there is nothing to pick, unless a smaller size was picked before. */
const showSizes = computed(() => props.sizes && props.total > Math.min(props.pageSize, DEFAULT_PAGE_SIZE))

const PAGE_BUTTON =
  'grid h-7 min-w-7 place-items-center rounded-md border px-2 text-xs font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const PLAIN = 'border-border bg-card text-foreground enabled:hover:bg-accent'

function handlePrevious() {
  emit('page', props.page - 1)
}

function handleNext() {
  emit('page', props.page + 1)
}

function handlePage(page: number) {
  if (page !== props.page) emit('page', page)
}

function handleSize(size: number) {
  if (size !== props.pageSize) emit('size', size)
}
</script>

<template>
  <div class="flex h-11 flex-none items-center gap-4 border-t border-border px-3">
    <p class="min-w-0 truncate text-xs tabular-nums text-muted-foreground">{{ text }}</p>
    <slot />
    <div class="ms-auto flex shrink-0 items-center gap-4">
      <div v-if="showSizes" class="inline-flex items-center gap-2 text-xs text-muted-foreground">
        {{ t('tools.names.rowsPerPage') }}
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              :aria-label="t('tools.names.rowsPerPageValue', { count: pageSize })"
              class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ formatNumber(pageSize) }}
              <ChevronDown :size="13" class="shrink-0" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="min-w-20">
            <DropdownMenuItem v-for="size in PAGE_SIZES" :key="size" @select="handleSize(size)">
              <span class="flex-1 tabular-nums">{{ formatNumber(size) }}</span>
              <Check v-if="size === pageSize" class="size-3.5 text-primary" aria-hidden="true" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <nav v-if="pages > 1" :aria-label="t('common.pagination.label')" class="flex items-center gap-1">
        <button
          type="button"
          :class="[PAGE_BUTTON, PLAIN]"
          :aria-label="t('common.pagination.previousPage')"
          :disabled="page <= 1"
          @click="handlePrevious"
        >
          <ChevronLeft :size="14" class="shrink-0 rtl:rotate-180" aria-hidden="true" />
        </button>
        <template v-for="{ key, item } in items" :key="key">
          <span v-if="item === 'gap'" class="px-1 text-xs text-muted-foreground" aria-hidden="true">...</span>
          <button
            v-else
            type="button"
            :class="[PAGE_BUTTON, item === page ? 'border-primary bg-primary text-primary-foreground' : PLAIN]"
            :aria-label="t('common.pagination.goToPage', { page: formatNumber(item) })"
            :aria-current="item === page ? 'page' : undefined"
            @click="handlePage(item)"
          >
            {{ formatNumber(item) }}
          </button>
        </template>
        <button
          type="button"
          :class="[PAGE_BUTTON, PLAIN]"
          :aria-label="t('common.pagination.nextPage')"
          :disabled="page >= pages"
          @click="handleNext"
        >
          <ChevronRight :size="14" class="shrink-0 rtl:rotate-180" aria-hidden="true" />
        </button>
      </nav>
    </div>
  </div>
</template>
