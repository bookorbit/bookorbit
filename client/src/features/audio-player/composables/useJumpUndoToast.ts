import { effectScope, watch } from 'vue'
import { toast } from 'vue-sonner'
import { i18n } from '@/i18n'
import { formatClock } from '../lib/timeline'
import { useAudiobookPlayer } from './useAudiobookPlayer'

let installed = false

/**
 * A long jump (the bar, a chapter, a bookmark, another device's place) offers a way back, wherever the
 * player is shown. Installed once for the app, outside any component, so the full player and the
 * dock never offer it twice.
 */
export function useJumpUndoToast() {
  if (installed) return
  installed = true
  const player = useAudiobookPlayer()
  effectScope(true).run(() => {
    watch(player.lastJump, (jump) => {
      if (!jump) {
        toast.dismiss('audio-player-jump')
        return
      }
      toast(i18n.global.t('audioPlayer.jump.moved', { from: formatClock(jump.from), to: formatClock(jump.to) }), {
        id: 'audio-player-jump',
        duration: 8000,
        action: { label: i18n.global.t('common.undo'), onClick: () => player.undoJump() },
      })
    })
  })
}
