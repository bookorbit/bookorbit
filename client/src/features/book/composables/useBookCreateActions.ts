import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { useRouter } from 'vue-router'
import { Permission, type BookCard } from '@bookorbit/types'

import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'
import { useAppInfo } from '@/features/settings/composables/useAppInfo'
import { useStoryGuideBuildRequest } from '@/features/story-guide/composables/useStoryGuideBuildRequest'
import { menuOpenerOf } from '@/lib/menu-opener'
import { hasReadAloudSources, hasStoryGuideText } from '../lib/book-create-actions'

type CreateActionBook = Pick<BookCard, 'id' | 'title' | 'status' | 'libraryId' | 'files'>

/**
 * The Create entries of a book's menu: Story guide and Read-aloud. Each shows only when the
 * account, the server and the book's own files allow it, decided from what the menu already holds
 * so a long list asks the server nothing. Picking one checks the book for real: the story guide
 * dialog asks for its status, and the Files tab asks before it offers a read-aloud.
 */
export function useBookCreateActions(book: MaybeRefOrGetter<CreateActionBook | null | undefined>) {
  const router = useRouter()
  const { hasPermission, isDemoRestrictedAccount } = usePermissions()
  const { isReadOnlyLibrary } = useLibraryPermissions()
  const { storyGuides, readAloud, supportsFeature } = useAppInfo()
  const { openStoryGuideBuild } = useStoryGuideBuildRequest()

  const offersStoryGuide = computed(() => {
    const current = toValue(book)
    if (!current || current.status === 'missing') return false
    if (!supportsFeature('story-guides') || storyGuides.value?.building !== true) return false
    if (!hasPermission(Permission.LibraryGenerateStoryGuide)) return false
    return hasStoryGuideText(current.files)
  })

  /** Demo accounts are refused by every read-aloud route, and a read-only library cannot take the new file. */
  const offersReadAloud = computed(() => {
    const current = toValue(book)
    if (!current || current.status === 'missing') return false
    if (readAloud.value?.workerConfigured !== true) return false
    if (!hasPermission(Permission.LibraryGenerateReadAloud) || isDemoRestrictedAccount.value) return false
    if (isReadOnlyLibrary(current.libraryId)) return false
    return hasReadAloudSources(current.files)
  })

  function openStoryGuide(event?: Event) {
    const current = toValue(book)
    if (!current || !offersStoryGuide.value) return
    const item = event?.currentTarget instanceof Element ? event.currentTarget : null
    openStoryGuideBuild({ bookId: current.id, title: current.title, opener: menuOpenerOf(item) })
  }

  /** The Files tab opens its read-aloud dialog once its own check says yes, and explains when it says no. */
  function openReadAloud() {
    const current = toValue(book)
    if (!current || !offersReadAloud.value) return
    void router.push({ name: 'book-detail', params: { bookId: current.id }, query: { tab: 'files', readAloud: 'create' } })
  }

  return { offersStoryGuide, offersReadAloud, openStoryGuide, openReadAloud }
}
