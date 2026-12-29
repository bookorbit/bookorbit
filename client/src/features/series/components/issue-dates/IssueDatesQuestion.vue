<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IssueDateQuestion, IssueNameAnswer } from '@bookorbit/types'
import IcuCountText from '@/components/IcuCountText.vue'
import { Button } from '@/components/ui/button'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { ANSWER_KEYS, endsWithExample, QUESTION_ANSWERS, questionSample, readingText } from '../../lib/issue-question'
import { DIALOG_BUTTON } from './styles'

const props = defineProps<{ question: IssueDateQuestion; model: IssueDatesModel }>()
const EXAMPLE = 'rounded-[4px] bg-surface-4 px-[5px] py-px font-bold'
const { t } = useI18n()

const box = ref<HTMLElement | null>(null)
const { version } = props.model

const answer = computed(() => props.model.answerOf(props.question))
const isPicked = computed(() => props.model.picks.value[props.question.shape] !== undefined)
/** How names are read that nobody was asked about: there to be changed, and no news. */
const isQuiet = computed(() => !!props.question.isAssumed && answer.value !== null && !isPicked.value)
const sample = computed(() => questionSample(props.question))
const options = computed(() =>
  QUESTION_ANSWERS[props.question.shape].map((value) => {
    const fields = sample.value.readings[value]
    return { value, label: t(`magazines.dates.question.answers.${ANSWER_KEYS[value]}`), result: fields ? readingText(t, fields) : '' }
  }),
)
const lead = computed(() => {
  void version.value
  if (props.question.count === 0) return null
  if (props.question.countIsMinimum) return 'lookLikeMinimum'
  const ends =
    props.question.shape !== 'NN-NN-YYYY' &&
    endsWithExample(
      sample.value.example,
      props.model.loadedRows().map(([, row]) => row),
    )
  return ends ? 'endLike' : 'lookLike'
})
const doneText = computed(() => {
  if (props.question.answer !== null && isPicked.value) return t('magazines.dates.question.reread')
  const future = t('magazines.dates.question.future')
  const { count, countIsMinimum } = props.question
  const filled = t(`magazines.dates.question.${countIsMinimum ? 'filledMinimum' : 'filled'}`, { count })
  return isPicked.value ? `${filled} ${future}` : future
})

/** The button that was pressed is gone, so the keyboard goes on from the one in its place. */
async function keepFocus() {
  await nextTick()
  box.value?.querySelector('button')?.focus()
}

function choose(value: IssueNameAnswer) {
  props.model.answer(props.question.shape, value)
  void keepFocus()
}

function handleChange() {
  props.model.reopen(props.question.shape)
  void keepFocus()
}
</script>

<template>
  <div
    ref="box"
    role="group"
    :aria-label="t('magazines.dates.question.label', { example: sample.example })"
    class="flex flex-none rounded-[10px] border p-3 text-[13px] leading-[18px] min-[850px]:flex-row min-[850px]:items-center min-[850px]:gap-[18px] min-[850px]:ps-3.5"
    :class="
      isQuiet
        ? 'flex-row items-center gap-3 border-border min-[850px]:py-1.5'
        : [
            'min-h-[66px] flex-col items-stretch gap-2.5 min-[850px]:py-2.5',
            answer === null
              ? 'border-volume-reading/50 bg-[color-mix(in_srgb,var(--volume-reading)_11%,var(--card))]'
              : 'border-success/45 bg-[color-mix(in_srgb,var(--success)_9%,var(--card))]',
          ]
    "
  >
    <template v-if="answer === null">
      <span class="min-w-0 flex-1">
        <IcuCountText v-if="lead" :keypath="`magazines.dates.question.${lead}`" :count="question.count" :example="sample.example"
          ><template #count="{ value }"
            ><b class="font-bold">{{ value }}</b></template
          ><template #example="{ value }"
            ><bdi dir="ltr" :class="EXAMPLE">{{ value }}</bdi></template
          ></IcuCountText
        >
        <i18n-t v-else keypath="magazines.dates.question.storedLike" tag="span" scope="global">
          <template #example
            ><bdi dir="ltr" :class="EXAMPLE">{{ sample.example }}</bdi></template
          >
        </i18n-t>
        {{ sample.asked ? t('magazines.dates.question.meaning', { number: sample.asked }) : t('magazines.dates.question.whichMonth') }}
      </span>
      <span class="flex w-full flex-none gap-2 min-[850px]:w-auto">
        <button
          v-for="option in options"
          :key="option.value"
          type="button"
          class="min-w-0 flex-[1_1_0] rounded-[8px] border border-input bg-card px-2.5 py-2 text-start hover:border-ring hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring min-[850px]:min-w-[148px] min-[850px]:flex-none min-[850px]:px-3 min-[850px]:py-[5px]"
          @click="choose(option.value)"
        >
          <span class="block text-[12.5px] leading-[17px] font-semibold">{{ option.label }}</span>
          <span class="block text-[12.5px] leading-[17px] text-muted-foreground">{{ option.result }}</span>
        </button>
      </span>
    </template>
    <template v-else>
      <span v-if="isQuiet" class="min-w-0 flex-1 text-muted-foreground">
        <i18n-t keypath="magazines.dates.question.storedLike" tag="span" scope="global">
          <template #example
            ><bdi dir="ltr" class="text-foreground" :class="EXAMPLE">{{ sample.example }}</bdi></template
          >
        </i18n-t>
        {{ t(`magazines.dates.question.readAs.${ANSWER_KEYS[answer]}`) }}
      </span>
      <span v-else class="min-w-0 flex-1" role="status">
        <b class="font-bold">{{ t(`magazines.dates.question.readAs.${ANSWER_KEYS[answer]}`) }}</b> {{ doneText }}
      </span>
      <Button variant="outline" :class="DIALOG_BUTTON" @click="handleChange">{{ t('magazines.dates.question.change') }}</Button>
    </template>
  </div>
</template>
