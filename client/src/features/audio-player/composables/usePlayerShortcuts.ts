import { onBeforeUnmount, onMounted, unref, type MaybeRef } from 'vue'
import { SPEED_KEY_STEP } from '../lib/player-options'
import { useAudiobookPlayer } from './useAudiobookPlayer'

const VOLUME_STEP = 0.05

interface ShortcutOptions {
  enabled: MaybeRef<boolean>
  onBookmark: () => void
  onMinimize: () => void
  onHelp: () => void
}

function typingInto(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (target as HTMLInputElement).type
  return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio'
}

function overlayOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-reka-popper-content-wrapper]') !== null
}

/** The full player's keys. Off while typing, while a dialog, menu or popover is open, and with modifier keys. */
export function usePlayerShortcuts(options: ShortcutOptions) {
  const player = useAudiobookPlayer()

  function handleKeydown(event: KeyboardEvent) {
    if (!unref(options.enabled) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    if (typingInto(event.target) || overlayOpen()) return
    const onRange = event.target instanceof HTMLInputElement && event.target.type === 'range'
    const key = event.key
    let handled = true
    switch (key) {
      case ' ':
      case 'k':
      case 'K':
        if (key === ' ' && event.target instanceof HTMLButtonElement) return
        player.toggle()
        break
      case 'j':
      case 'J':
        player.skipBack()
        break
      case 'l':
      case 'L':
        player.skipForward()
        break
      case 'ArrowLeft':
        if (onRange) return
        player.skipBack()
        break
      case 'ArrowRight':
        if (onRange) return
        player.skipForward()
        break
      case '[':
        player.previousChapter()
        break
      case ']':
        player.nextChapter()
        break
      case 'ArrowUp':
        if (onRange || !player.volumeAdjustable) return
        player.setVolume(player.volume.value + VOLUME_STEP)
        break
      case 'ArrowDown':
        if (onRange || !player.volumeAdjustable) return
        player.setVolume(player.volume.value - VOLUME_STEP)
        break
      case 'm':
      case 'M':
        player.toggleMute()
        break
      case 'b':
      case 'B':
        options.onBookmark()
        break
      case '<':
      case ',':
        if (key === ',' && !event.shiftKey) return
        player.setSpeed(player.speed.value - SPEED_KEY_STEP)
        break
      case '>':
      case '.':
        if (key === '.' && !event.shiftKey) return
        player.setSpeed(player.speed.value + SPEED_KEY_STEP)
        break
      case 'Escape':
        options.onMinimize()
        break
      case '?':
        options.onHelp()
        break
      default:
        if (/^[0-9]$/.test(key)) {
          player.seekTo(player.chapterStart.value + (Number(key) / 10) * player.chapterLength.value, { undoable: true })
        } else {
          handled = false
        }
    }
    if (handled) event.preventDefault()
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))
}
