import { normalizeTitleText } from './title-match';

export function discoveryTitle(title: string): string {
  const [main, ...suffixes] = title.split(/[:([]/);
  const distinguishing = suffixes.filter((part) => /\d|\b(book|volume|part|workbook|sequel|series|guide|summary|companion|vol)\b/i.test(part));
  return normalizeTitleText([main, ...distinguishing].join(' ').replace(/&/g, ' and '));
}

export function discoveryWorkKey(title: string, author: string): string {
  return discoveryTitle(title) + '|' + normalizeTitleText(author);
}
