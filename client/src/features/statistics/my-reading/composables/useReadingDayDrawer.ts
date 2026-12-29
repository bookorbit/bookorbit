import { ref } from 'vue'

const selectedDay = ref<string | null>(null)

/** The day whose sessions the drawer shows; the calendar marks it while the drawer is open. */
export function useReadingDayDrawer() {
  function openDay(day: string) {
    selectedDay.value = day
  }

  function close() {
    selectedDay.value = null
  }

  return { selectedDay, openDay, close }
}
