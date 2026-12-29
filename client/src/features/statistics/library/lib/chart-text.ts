/** Text safe inside an ECharts rich-text run (`{style|text}`), where a brace would end or open a run. */
export function richText(value: string): string {
  return value.replace(/\{/g, '(').replace(/\}/g, ')')
}
