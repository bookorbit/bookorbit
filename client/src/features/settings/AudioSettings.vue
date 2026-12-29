<script setup lang="ts">
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AudioReaderSettings } from '@bookorbit/types'
import { useReaderDefaultSettings } from '@/features/reader/shared/composables/useReaderSettings'
import SettingsPageHeader from './SettingsPageHeader.vue'
import SettingsResetAction from './SettingsResetAction.vue'
import { usePlayerFormat } from '@/features/audio-player/composables/usePlayerFormat'
import { SKIP_CHOICES, SPEED_PRESETS } from '@/features/audio-player/lib/player-options'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    embedded?: boolean
  }>(),
  {
    embedded: false,
  },
)

const { effective, load, update, reset } = useReaderDefaultSettings<AudioReaderSettings>('m4b')
const format = usePlayerFormat()

function secondsLabel(seconds: number): string {
  return t('audioPlayer.settings.seconds', { seconds })
}

onMounted(load)
</script>

<template>
  <div
    class="[&_.settings-hint]:overflow-hidden [&_.settings-hint]:text-ellipsis [&_.settings-hint]:whitespace-nowrap md:[&_.settings-hint]:overflow-visible md:[&_.settings-hint]:whitespace-normal"
  >
    <SettingsPageHeader v-if="!props.embedded" :title="t('settings.reader.audio.title')" :subtitle="t('settings.reader.audio.subtitle')" />

    <!-- Playback -->
    <div class="mb-6">
      <p class="settings-group-label">
        {{ t('settings.reader.audio.playback') }}
      </p>
      <div class="settings-card">
        <!-- Playback speed -->
        <div class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.reader.audio.playbackSpeed') }}
            </p>
            <p class="settings-hint overflow-hidden text-ellipsis whitespace-nowrap md:overflow-visible md:whitespace-normal">
              {{ t('settings.reader.audio.playbackSpeedHint') }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2 self-start md:self-auto md:justify-end">
            <button
              v-for="speed in SPEED_PRESETS"
              :key="speed"
              class="h-8 md:h-7 px-3 text-xs border-2 transition-colors font-medium rounded-md"
              :class="
                effective.playbackSpeed === speed
                  ? 'border-primary text-primary bg-primary/8'
                  : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
              "
              @click="update({ playbackSpeed: speed })"
            >
              {{ format.speed(speed) }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Skip controls -->
    <div class="mb-6">
      <p class="settings-group-label">
        {{ t('settings.reader.audio.skipControls') }}
      </p>
      <div class="settings-card">
        <!-- Skip back -->
        <div class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.reader.audio.skipBack') }}
            </p>
            <p class="settings-hint overflow-hidden text-ellipsis whitespace-nowrap md:overflow-visible md:whitespace-normal">
              {{ t('settings.reader.audio.skipBackHint') }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2 self-start md:self-auto md:justify-end">
            <button
              v-for="secs in SKIP_CHOICES"
              :key="secs"
              class="h-8 md:h-7 px-3 text-xs border-2 transition-colors font-medium rounded-md"
              :class="
                effective.skipBackSeconds === secs
                  ? 'border-primary text-primary bg-primary/8'
                  : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
              "
              @click="update({ skipBackSeconds: secs })"
            >
              {{ secondsLabel(secs) }}
            </button>
          </div>
        </div>

        <!-- Skip forward -->
        <div class="settings-row">
          <div>
            <p class="settings-label">
              {{ t('settings.reader.audio.skipForward') }}
            </p>
            <p class="settings-hint overflow-hidden text-ellipsis whitespace-nowrap md:overflow-visible md:whitespace-normal">
              {{ t('settings.reader.audio.skipForwardHint') }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2 self-start md:self-auto md:justify-end">
            <button
              v-for="secs in SKIP_CHOICES"
              :key="secs"
              class="h-8 md:h-7 px-3 text-xs border-2 transition-colors font-medium rounded-md"
              :class="
                effective.skipForwardSeconds === secs
                  ? 'border-primary text-primary bg-primary/8'
                  : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
              "
              @click="update({ skipForwardSeconds: secs })"
            >
              {{ secondsLabel(secs) }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <SettingsResetAction @reset="reset" />
  </div>
</template>
