<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import IcuCountText from '@/components/IcuCountText.vue'
import { formatCount } from '../../shared/lib/format'
import StatsBar from './StatsBar.vue'
import StatsMore from './StatsMore.vue'
import StatsRow from './StatsRow.vue'

/** Ranked rows of names with their book counts, each opening its page or its books; ten, then the rest. */
const props = defineProps<{
  items: Array<{ key: string | number; name: string; books: number; to: RouteLocationRaw }>
  color: string
}>()

const BASE = 10

const { t } = useI18n()
const open = ref(false)
const shown = computed(() => (open.value ? props.items : props.items.slice(0, BASE)))
const max = computed(() => Math.max(0, ...props.items.map((item) => item.books)))
</script>

<template>
  <div class="@container">
    <ol class="m-0 grid list-none gap-0.5 p-0">
      <li v-for="(item, index) in shown" :key="item.key">
        <StatsRow :to="item.to" class="grid-cols-[minmax(0,230px)_minmax(0,1fr)_68px_14px] @max-[480px]:grid-cols-[minmax(0,1fr)_64px_14px]">
          <span class="flex min-w-0 items-center gap-[7px] whitespace-nowrap">
            <span class="text-muted-foreground w-[18px] shrink-0 text-[11.5px] tabular-nums">{{ formatCount(index + 1) }}</span>
            <span class="truncate">{{ item.name }}</span>
          </span>
          <StatsBar :value="item.books" :max="max" :color="color" class="@max-[480px]:hidden" />
          <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums">
            <IcuCountText keypath="statistics.library.books" :count="item.books"
              ><template #count="{ value }"
                ><b class="text-foreground font-semibold">{{ value }}</b></template
              ></IcuCountText
            >
          </span>
        </StatsRow>
      </li>
    </ol>
    <StatsMore
      v-if="items.length > BASE"
      v-model="open"
      :label="t('statistics.library.showTop', { count: items.length })"
      :less-label="t('statistics.library.showFewer')"
    />
  </div>
</template>
