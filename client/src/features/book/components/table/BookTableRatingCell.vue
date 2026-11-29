<script setup lang="ts">
import PersonalRatingStars from '../PersonalRatingStars.vue'

defineProps<{
  value: number | null
  isReadOnly?: boolean
}>()

const emit = defineEmits<{ save: [value: number | null] }>()

function handleRate(rating: number | null) {
  emit('save', rating)
}
</script>

<template>
  <PersonalRatingStars :rating="value" :interactive="!isReadOnly" :size="13" @rate="handleRate" />
</template>
