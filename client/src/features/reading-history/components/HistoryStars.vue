<script setup lang="ts">
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'

withDefaults(
  defineProps<{
    rating: number | null
    interactive?: boolean
    size?: number
    busy?: boolean
  }>(),
  { size: 12 },
)

const emit = defineEmits<{ rate: [rating: number | null] }>()

function handleRate(rating: number | null) {
  emit('rate', rating)
}
</script>

<template>
  <PersonalRatingStars :rating="rating" :interactive="interactive" :size="size" :disabled="busy" history @rate="handleRate" />
</template>
