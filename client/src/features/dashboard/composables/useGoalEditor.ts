import { ref } from 'vue'

const requests = ref(0)

/** Lets another card open the goal card's own editor. */
export function useGoalEditor() {
  function editGoal() {
    requests.value += 1
  }

  return { requests, editGoal }
}
