import { shallowRef } from 'vue'

export interface StoryGuideBuildRequest {
  bookId: number
  title: string | null
  /** The control that asked, so focus goes back to it when the dialog closes. */
  opener: HTMLElement | null
}

const request = shallowRef<StoryGuideBuildRequest | null>(null)

/** The app-wide Build story guide dialog, asked for from any book's menu, one book at a time. */
export function useStoryGuideBuildRequest() {
  function openStoryGuideBuild(next: StoryGuideBuildRequest) {
    request.value = next
  }

  function closeStoryGuideBuild() {
    request.value = null
  }

  return { request, openStoryGuideBuild, closeStoryGuideBuild }
}
