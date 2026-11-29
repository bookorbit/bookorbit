<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Monitor, Moon, Sun } from '@lucide/vue'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { THEME_STYLES, type ThemeStyleDefinition } from '@/lib/theme-styles'
import { ACCENT_ROWS, BACKGROUND_OPTIONS, RADIUS_OPTIONS, useThemeStore } from '@/stores/theme'
import SurfacePalettePicker from '@/components/SurfacePalettePicker.vue'
import GlowReachPicker from '@/components/GlowReachPicker.vue'
import GlowTexturePicker from '@/components/GlowTexturePicker.vue'
import AppearancePreferenceStorage from './AppearancePreferenceStorage.vue'

const { t } = useI18n()
const themeStore = useThemeStore()
const showSurfaceBrightness = computed(() => themeStore.resolvedTheme === 'dark' && themeStore.appearanceControls.brightness)
// A style whose glow spills onto the cards spends the first half of the reach on brightness, not distance.
const topGlowHint = computed(() =>
  themeStore.glowSpillAvailable ? t('settings.appearance.theme.topGlow.hintSpill') : t('settings.appearance.theme.topGlow.hint'),
)

const backgroundGroups = computed<{ label: string; ids: string[] }[]>(() => [
  {
    label: t('settings.appearance.theme.backgroundGroups.fundamental'),
    ids: ['none', 'dots', 'cross', 'millimeter'],
  },
  {
    label: t('settings.appearance.theme.backgroundGroups.structural'),
    ids: ['blueprint', 'brushed', 'scanlines', 'vinyl', 'carbon', 'perforated'],
  },
  {
    label: t('settings.appearance.theme.backgroundGroups.ambient'),
    ids: ['aurora', 'horizon', 'glow', 'mesh', 'elevation'],
  },
  {
    label: t('settings.appearance.theme.backgroundGroups.refractive'),
    ids: ['prism', 'spectrum', 'spectrum-x', 'spectrum-plus', 'eclipse'],
  },
])

function selectStyle(style: ThemeStyleDefinition) {
  themeStore.setStyle(style.id)
}

function handleLightTheme() {
  themeStore.setTheme('light')
}

function handleDarkTheme() {
  themeStore.setTheme('dark')
}

function handleSystemTheme() {
  themeStore.setTheme('system')
}

function resetBrightness() {
  themeStore.setBrightness(0)
}

function handleBrightnessInput(event: Event) {
  themeStore.setBrightness(Number((event.target as HTMLInputElement).value))
}
</script>

<template>
  <div class="space-y-6">
    <AppearancePreferenceStorage />

    <div>
      <p class="settings-group-label">
        {{ t('settings.appearance.theme.title') }}
      </p>
      <div class="settings-card">
        <div class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.appearance.theme.style.label') }}
            </p>
            <p class="settings-hint settings-prose">
              {{ t(themeStore.styleDefinition.descriptionKey) }}
            </p>
          </div>
          <div class="flex items-center gap-1 p-1 rounded-lg border border-border bg-muted/50 self-start">
            <button
              v-for="style in THEME_STYLES"
              :key="style.id"
              type="button"
              class="px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              :class="themeStore.style === style.id ? 'bg-background shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'"
              :aria-pressed="themeStore.style === style.id"
              @click="selectStyle(style)"
            >
              {{ t(style.labelKey) }}
            </button>
          </div>
        </div>

        <div v-if="themeStore.appearanceControls.surfacePalette" class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.appearance.theme.surfacePalette.label') }}
            </p>
            <p class="settings-hint">
              {{ t('settings.appearance.theme.surfacePalette.hint') }}
            </p>
          </div>
          <SurfacePalettePicker class="self-start md:w-80 md:shrink-0" />
        </div>

        <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
          <p class="settings-label mb-0.5">
            {{ t('settings.appearance.theme.topGlow.label') }}
          </p>
          <p class="settings-hint mb-3">
            {{ topGlowHint }}
          </p>
          <GlowReachPicker />
        </div>

        <div v-if="themeStore.appearanceControls.glowTexture" class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
          <p class="settings-label mb-0.5">
            {{ t('settings.appearance.theme.glowTexture.label') }}
          </p>
          <p class="settings-hint mb-3">
            {{ t('settings.appearance.theme.glowTexture.hint') }}
          </p>
          <GlowTexturePicker />
        </div>

        <div class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.appearance.theme.colorScheme.label') }}
            </p>
            <p class="settings-hint">
              {{ t('settings.appearance.theme.colorScheme.hint') }}
            </p>
          </div>
          <div class="flex items-center gap-1 p-1 rounded-lg border border-border bg-muted/50 self-start">
            <button
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              :class="themeStore.theme === 'light' ? 'bg-background shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'"
              @click="handleLightTheme"
            >
              <Sun :size="12" /> {{ t('settings.appearance.themeMode.light') }}
            </button>
            <button
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              :class="themeStore.theme === 'dark' ? 'bg-background shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'"
              @click="handleDarkTheme"
            >
              <Moon :size="12" /> {{ t('settings.appearance.themeMode.dark') }}
            </button>
            <button
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              :class="themeStore.theme === 'system' ? 'bg-background shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'"
              @click="handleSystemTheme"
            >
              <Monitor :size="12" />
              {{ t('settings.appearance.themeMode.system') }}
            </button>
          </div>
        </div>

        <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
          <p class="settings-label mb-0.5">
            {{ t('settings.appearance.theme.accentColor.label') }}
          </p>
          <p class="text-xs text-muted-foreground mb-3">
            {{ t('settings.appearance.theme.accentColor.hint') }}
          </p>
          <div class="overflow-x-auto no-scrollbar px-1 py-0.5">
            <div class="space-y-2 w-max">
              <div v-for="(row, rowIndex) in ACCENT_ROWS" :key="rowIndex" class="flex items-center gap-1.5">
                <Tooltip v-for="opt in row" :key="opt.id">
                  <TooltipTrigger as-child>
                    <button
                      class="w-7 h-7 md:w-5 md:h-5 rounded-full transition-all hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card shrink-0"
                      :class="opt.swatchClass"
                      :aria-label="t(opt.labelKey)"
                      :style="{
                        backgroundColor: opt.color,
                        outline: themeStore.accent === opt.id ? `2px solid ${opt.color}` : 'none',
                        outlineOffset: '2px',
                        transform: themeStore.accent === opt.id ? 'scale(1.25)' : '',
                      }"
                      @click="themeStore.setAccent(opt.id)"
                    />
                  </TooltipTrigger>
                  <TooltipContent>{{ t(opt.labelKey) }}</TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.appearance.theme.cornerRadius.label') }}
            </p>
            <p class="settings-hint">
              {{ t('settings.appearance.theme.cornerRadius.hint') }}
            </p>
          </div>
          <div class="flex items-center gap-1.5 self-start">
            <button
              v-for="opt in RADIUS_OPTIONS"
              :key="opt.id"
              class="h-7 px-3 text-xs border-2 transition-colors font-medium"
              :style="{
                borderRadius: opt.id === 'sharp' ? '2px' : opt.id === 'default' ? '6px' : opt.id === 'rounded' ? '14px' : '999px',
              }"
              :class="
                themeStore.radius === opt.id
                  ? 'border-primary text-primary bg-primary/8'
                  : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
              "
              @click="themeStore.setRadius(opt.id)"
            >
              {{ t(opt.labelKey) }}
            </button>
          </div>
        </div>

        <div v-if="showSurfaceBrightness" class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
          <div class="mb-3">
            <div class="flex items-center justify-between gap-3 mb-0.5">
              <p class="settings-label">
                {{ t('settings.appearance.theme.surfaceBrightness.label') }}
              </p>
              <div class="flex items-center gap-2">
                <span class="settings-value md:hidden">{{ themeStore.brightness }}%</span>
                <Button v-if="themeStore.brightness > 0" variant="ghost" size="sm" @click="resetBrightness">
                  {{ t('settings.appearance.theme.surfaceBrightness.reset') }}
                </Button>
              </div>
            </div>
            <p class="settings-hint">
              {{ t('settings.appearance.theme.surfaceBrightness.hint') }}
            </p>
            <div>
              <span class="settings-value hidden md:inline">{{ themeStore.brightness }}%</span>
            </div>
          </div>
          <input
            :value="themeStore.brightness"
            type="range"
            min="0"
            max="100"
            step="5"
            class="w-full accent-primary cursor-pointer"
            @input="handleBrightnessInput"
          />
        </div>
      </div>
    </div>

    <div v-if="themeStore.appearanceControls.background">
      <p class="settings-group-label">
        {{ t('settings.appearance.theme.libraryBackground.title') }}
      </p>
      <div class="settings-card">
        <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
          <div class="mb-3">
            <div>
              <p class="settings-label">
                {{ t('settings.appearance.theme.libraryBackground.pattern.label') }}
              </p>
              <p class="settings-hint">
                {{ t('settings.appearance.theme.libraryBackground.pattern.hint') }}
              </p>
            </div>
          </div>
          <div class="space-y-5 md:space-y-6">
            <div v-for="group in backgroundGroups" :key="group.label">
              <p class="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mb-2.5 ml-0.5">
                {{ group.label }}
              </p>
              <div
                class="flex items-center gap-3 md:gap-4 overflow-x-auto md:overflow-visible md:flex-wrap pb-1 pt-0.5 px-0.5 md:pt-0 md:px-0 md:pb-0 no-scrollbar"
              >
                <Tooltip v-for="opt in BACKGROUND_OPTIONS.filter((o) => group.ids.includes(o.id))" :key="opt.id">
                  <TooltipTrigger as-child>
                    <button
                      type="button"
                      class="w-14 h-10 rounded-xs overflow-hidden transition-all ring-2 focus:outline-none shrink-0"
                      :class="
                        themeStore.background === opt.id ? 'ring-primary shadow-xs shadow-primary/20' : 'ring-border hover:ring-muted-foreground/40'
                      "
                      @click="themeStore.setBackground(opt.id)"
                    >
                      <div class="w-full h-full bg-background [transform:translate(0)] pattern-preview" :class="opt.cssClass" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{{ t(opt.labelKey) }}</TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
