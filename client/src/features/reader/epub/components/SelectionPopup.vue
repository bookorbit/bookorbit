<script setup lang="ts">
import { computed, ref, shallowRef, watch, type CSSProperties } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { BookA, Check, Copy, FileText, Headphones, Highlighter, Languages, Search, Trash2 } from '@lucide/vue'
import { ANNOTATION_HIGHLIGHT_COLORS } from '@bookorbit/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { copyToClipboard } from '@/lib/clipboard'
import type { SelectionDetail } from '../composables/useFoliateSelection'

const { t } = useI18n()

const props = defineProps<{
  visible: boolean
  getAnchor: SelectionDetail['getAnchor'] | null
  selectedText: string
  overlappingAnnotationId: number | null
  isTtsAvailable: boolean
}>()

const emit = defineEmits<{
  copy: []
  highlight: [color: string, style: string]
  search: []
  translate: []
  define: []
  note: []
  deleteAnnotation: [id: number]
  dismiss: []
  readFromHere: []
}>()

const showColorPicker = ref(false)
const copied = ref(false)
const popup = ref<HTMLElement | null>(null)
const position = shallowRef<{ left: string; top: string } | null>(null)

const VIEWPORT_PADDING = 8
const SELECTION_GAP = 10
const viewport = shallowRef(getViewportBounds())
const popupStyle = computed<CSSProperties>(() => ({
  ...position.value,
  maxWidth: `${viewport.value.right - viewport.value.left}px`,
  maxHeight: `${viewport.value.bottom - viewport.value.top}px`,
  visibility: position.value ? undefined : 'hidden',
}))

function getViewportBounds() {
  const visual = window.visualViewport
  const width = visual?.width ?? window.innerWidth
  const height = visual?.height ?? window.innerHeight
  const x = visual?.offsetLeft ?? 0
  const y = visual?.offsetTop ?? 0
  const paddingX = Math.min(VIEWPORT_PADDING, width / 4)
  const paddingY = Math.min(VIEWPORT_PADDING, height / 4)
  return { left: x + paddingX, right: x + width - paddingX, top: y + paddingY, bottom: y + height - paddingY }
}

function updateViewport() {
  viewport.value = getViewportBounds()
}

function updatePosition() {
  if (!popup.value || !props.getAnchor) {
    position.value = null
    return
  }

  const bounds = viewport.value
  const anchor = props.getAnchor()
  const { width, height } = popup.value.getBoundingClientRect()
  const spaceAbove = anchor.top - SELECTION_GAP - bounds.top
  const spaceBelow = bounds.bottom - anchor.bottom - SELECTION_GAP
  const placeAbove = spaceAbove >= height || (spaceBelow < height && spaceAbove >= spaceBelow)
  const desiredTop = placeAbove ? anchor.top - SELECTION_GAP - height : anchor.bottom + SELECTION_GAP
  const left = `${Math.max(bounds.left, Math.min(anchor.x - width / 2, bounds.right - width))}px`
  const top = `${Math.max(bounds.top, Math.min(desiredTop, bounds.bottom - height))}px`
  if (position.value?.left !== left || position.value.top !== top) position.value = { left, top }
}

watch([popup, () => props.getAnchor, showColorPicker, () => viewport.value], updatePosition, { flush: 'post' })
useResizeObserver(popup, updatePosition, { box: 'border-box' })
useEventListener('resize', updateViewport)
useEventListener(window.visualViewport, ['resize', 'scroll'], updateViewport)

watch(
  () => props.visible,
  (visible) => {
    if (!visible) showColorPicker.value = false
  },
)

const colors = ANNOTATION_HIGHLIGHT_COLORS

const styles = [
  { id: 'highlight', label: 'H', nameKey: 'reader.selection.styles.highlight' },
  { id: 'underline', label: 'U', nameKey: 'reader.selection.styles.underline' },
  { id: 'strikethrough', label: 'S', nameKey: 'reader.selection.styles.strikethrough' },
  { id: 'squiggly', label: '~', nameKey: 'reader.selection.styles.squiggly' },
]

const selectedColor = ref('#FACC15')
const selectedStyle = ref('highlight')

function onHighlightClick() {
  if (showColorPicker.value) {
    applyHighlight()
  } else {
    showColorPicker.value = true
  }
}

function selectColor(color: string) {
  selectedColor.value = color
}

function selectStyle(style: string) {
  selectedStyle.value = style
}

function applyHighlight() {
  emit('highlight', selectedColor.value, selectedStyle.value)
  showColorPicker.value = false
}

function dismiss() {
  emit('dismiss')
}

async function onCopy() {
  const didCopy = await copyToClipboard(props.selectedText)
  if (!didCopy) return

  copied.value = true
  await new Promise((resolve) => setTimeout(resolve, 1500))
  copied.value = false
  emit('copy')
}
</script>

<template>
  <Teleport to="body">
    <template v-if="visible">
      <div class="fixed inset-0 z-[59]" @click="dismiss" />
      <div ref="popup" class="fixed z-[60] w-max select-none" :style="popupStyle" @mousedown.stop>
        <div
          class="bg-card text-card-foreground rounded-lg shadow-xl border border-border p-1.5 flex max-h-[inherit] flex-col gap-1 overflow-auto overscroll-contain [&>*]:shrink-0"
        >
          <div class="flex flex-wrap gap-1 [&>button]:shrink-0">
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors"
                  :class="copied ? 'text-green-500' : 'text-muted-foreground hover:text-foreground'"
                  :aria-label="copied ? t('reader.selection.copied') : t('reader.selection.copy')"
                  @click="onCopy"
                >
                  <Check v-if="copied" :size="15" />
                  <Copy v-else :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ copied ? t('reader.selection.copied') : t('reader.selection.copy') }}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors"
                  :class="showColorPicker ? 'bg-yellow-100 text-yellow-600' : 'text-muted-foreground hover:text-foreground'"
                  :aria-label="t('reader.selection.highlight')"
                  @click="onHighlightClick"
                >
                  <Highlighter :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('reader.selection.highlight') }}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                  :aria-label="t('common.search')"
                  @click="emit('search')"
                >
                  <Search :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('common.search') }}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                  :aria-label="t('reader.selection.translate')"
                  @click="emit('translate')"
                >
                  <Languages :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('reader.selection.translate') }}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                  :aria-label="t('reader.selection.define')"
                  @click="emit('define')"
                >
                  <BookA :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('reader.selection.define') }}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                  :aria-label="t('reader.note.title')"
                  @click="emit('note')"
                >
                  <FileText :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('reader.note.title') }}</TooltipContent>
            </Tooltip>

            <Tooltip v-if="overlappingAnnotationId !== null">
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors text-destructive hover:text-destructive"
                  :aria-label="t('reader.selection.deleteAnnotation')"
                  @click="emit('deleteAnnotation', overlappingAnnotationId!)"
                >
                  <Trash2 :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('reader.selection.deleteAnnotation') }}</TooltipContent>
            </Tooltip>

            <Tooltip v-if="isTtsAvailable">
              <TooltipTrigger as-child>
                <button
                  class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
                  :aria-label="t('reader.selection.readFromHere')"
                  @click="emit('readFromHere')"
                >
                  <Headphones :size="15" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{{ t('reader.selection.readFromHere') }}</TooltipContent>
            </Tooltip>
          </div>

          <div v-if="showColorPicker" class="border-t border-border pt-1.5 space-y-1.5">
            <div class="flex flex-wrap gap-1 px-0.5">
              <button
                v-for="c in colors"
                :key="c.hex"
                class="w-6 h-6 shrink-0 rounded-full border-2 transition-all hover:scale-110"
                :class="selectedColor === c.hex ? 'border-foreground scale-110' : 'border-transparent'"
                :style="{ background: c.hex }"
                :title="t(`annotations.colors.${c.name}`)"
                :aria-label="t('reader.selection.color', { color: t(`annotations.colors.${c.name}`) })"
                :aria-pressed="selectedColor === c.hex"
                @click="selectColor(c.hex)"
              >
                <span class="sr-only">{{ t(`annotations.colors.${c.name}`) }}</span>
              </button>
            </div>
            <div class="flex flex-wrap gap-1 px-0.5">
              <button
                v-for="s in styles"
                :key="s.id"
                class="w-6 h-6 shrink-0 rounded-xs text-xs font-bold transition-colors border"
                :class="
                  selectedStyle === s.id ? 'bg-primary text-primary-foreground border-primary' : 'border-border hover:bg-muted text-muted-foreground'
                "
                :aria-label="t('reader.selection.style', { style: t(s.nameKey) })"
                :aria-pressed="selectedStyle === s.id"
                @click="selectStyle(s.id)"
              >
                {{ s.label }}
              </button>
              <button
                class="grow basis-16 wrap-anywhere ms-1 px-2 py-0.5 rounded-xs text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                @click="applyHighlight"
              >
                {{ t('reader.selection.apply') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>
  </Teleport>
</template>
