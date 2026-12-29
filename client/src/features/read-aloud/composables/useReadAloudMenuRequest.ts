import { shallowRef } from 'vue'

export interface ReadAloudMenuRequest {
  bookId: number
  title: string | null
  fileIds: number[]
  language: string | null
  opener: HTMLElement | null
}

const request = shallowRef<ReadAloudMenuRequest | null>(null)

export function useReadAloudMenuRequest() {
  function openReadAloudMenu(next: ReadAloudMenuRequest) {
    request.value = next
  }

  function closeReadAloudMenu() {
    request.value = null
  }

  return { request, openReadAloudMenu, closeReadAloudMenu }
}
