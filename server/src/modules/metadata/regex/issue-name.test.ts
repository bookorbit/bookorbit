import {
  applyIssueNaming,
  isValidSeriesIndex,
  ISSUE_LABEL_MAX_LENGTH,
  type IssueDate,
  type IssueNameReading,
  type IssueNameShape,
  type IssueNaming,
  parseIssueDate,
  parseIssueNumber,
  readIssuePath,
  SERIES_INDEX_MAX_LENGTH,
  settleIssueShapes,
} from '@bookorbit/types';
import { describe, expect, it } from 'vitest';

type Extra = {
  volume?: string;
  label?: string;
  /** The label of a special. */
  special?: string | null;
  /** The shape that leaves the name undated. */
  unclear?: IssueNameShape;
};
type Row = [path: string, seriesName: string | null, date: string | null, number?: string | null, extra?: Extra];

/** "1928", "1928-07" and "1928-07-15" by precision, with a slash before an end. */
function dateText(issueDate: IssueDate | null): string | null {
  if (!issueDate) return null;
  const { date, precision, endDate } = issueDate;
  const cut = (day: string) => day.slice(0, { year: 4, month: 7, day: 10 }[precision]);
  return endDate ? `${cut(date)}/${cut(endDate)}` : cut(date);
}

function summary({ seriesName, date, number, numberEnd, volume, label, special, twoWay }: IssueNameReading) {
  return {
    seriesName,
    date: dateText(date),
    number: numberEnd ? `${number}-${numberEnd}` : number,
    volume,
    label,
    special,
    unclear: twoWay && !twoWay.applied ? twoWay.shape : null,
  };
}

function expected([, seriesName, date, number = null, extra = {}]: Row): ReturnType<typeof summary> {
  const { volume = null, label = null, special, unclear = null } = extra;
  return { seriesName, date, number, volume, label: special ?? label, special: special !== undefined, unclear };
}

function readsRows(rows: readonly Row[]) {
  it.each(rows.map((row) => [row[0], row] as const))('%s', (path, row) => {
    expect(summary(readIssuePath(path))).toEqual(expected(row));
  });
}

const dateOf = (path: string, options?: Parameters<typeof readIssuePath>[1]) => dateText(readIssuePath(path, options).date);
const typedDate = (text: string) => dateText(parseIssueDate(text));

/** Names that people, programs and archives published. */
const PUBLISHED_NAMES: readonly Row[] = [
  ['Wired/US/Wired Vol 2010 #1.pdf', 'Wired US', '2010', '1'],
  ['Wired/UK/Wired Vol 2010 #1.pdf', 'Wired UK', '2010', '1'],
  ['Wired/2018/Wired #1.pdf', 'Wired', '2018', '1'],
  ['UK World - 2018 April.pdf', 'UK World', '2018-04'],
  ['Magazine/Magazine.091.2024.04.pdf', 'Magazine', '2024-04', '91'],
  ['OtherMagazine/OtherMagazine.2023.01.010.pdf', 'OtherMagazine', '2023-01', '10'],
  ['Berliner Zeitung/Berliner Zeitung - 1945-05-22.pdf', 'Berliner Zeitung', '1945-05-22'],
  ['Berliner Zeitung/Berliner Zeitung - 1945-05-24 (Beilage).pdf', 'Berliner Zeitung', '1945-05-24', null, { special: 'Beilage' }],
  ['Micky Maus Magazin/1951/Micky Maus Magazin -v1951 #1.cbz', 'Micky Maus Magazin', '1951', '1'],
  ['ACE/ACE01-Oct87.pdf', 'ACE', '1987-10', '1'],
  ['AmigaFormat/AmigaFormat001-Aug89.pdf', 'AmigaFormat', '1989-08', '1'],
  ['AmigaFormat/AmigaFormat042-Jan93.pdf', 'AmigaFormat', '1993-01', '42'],
  [
    'AmigaFormat/AmigaFormat042Supplement-GetTheMostOutOfYourAmiga1993.pdf',
    'AmigaFormat',
    null,
    '42',
    { special: 'Supplement GetTheMostOutOfYourAmiga' },
  ],
  ['AmigaFormat/Specials/AmigaFormatSpecial-Annual-1992.pdf', 'AmigaFormat', '1992', null, { special: 'Special Annual' }],
  ['BEEBUG/Volume 01/BEEBUG0101-Apr82.pdf', 'BEEBUG', '1982-04', '1', { volume: '1' }],
  ['BEEBUG/Volume 02/BEEBUG0205-Oct83.pdf', 'BEEBUG', '1983-10', '5', { volume: '2' }],
  ['BEEBUG/Volume 04/BEEBUG0405supplement.pdf', 'BEEBUG', null, '5', { volume: '4', special: 'supplement' }],
  ['magazine/new-yorker/2022/new-yorker-2022-01-10.pdf', 'new-yorker', '2022-01-10'],
  ['newspapers/jan2022/nyt-2022-01-10.pdf', 'nyt', '2022-01-10'],
  ['2023-01.pdf', null, '2023-01'],
  ['2023-01-19.pdf', null, '2023-01-19'],
  ['2023-Jan-Feb.pdf', null, '2023-01/2023-02'],
  ['2019-Jul-Aug-Sep.pdf', null, '2019-07/2019-09'],
  ['2023-Spring.pdf', null, '2023-04', null, { label: 'Spring' }],
  ['2021-Fall.pdf', null, '2021-10', null, { label: 'Fall' }],
  ['National Geographic 2021-01.pdf', 'National Geographic', '2021-01'],
  // A book. Its year is no issue date, but nothing in the name says so.
  ['Insight Guides - South India (2017).epub', 'Insight Guides - South India', '2017'],
  ['Tolkien, J.R.R. - The Hobbit.epub', null, null],
  ['National Lampoon/SP1 High School Yearbook Parody.pdf', 'National Lampoon', null, null, { special: 'High School Yearbook Parody' }],
  ['Volume 249 Number 06 June 2026.pdf', null, '2026-06', '6', { volume: '249' }],
  ['Issue 971 June 2026.pdf', null, '2026-06', '971'],
  ['Issue 34.02 March-April 2026.pdf', null, '2026-03/2026-04', '2', { volume: '34' }],
  ['May 11 & 18, 2026.pdf', null, '2026-05-11/2026-05-18'],
  ['Cooking with Herbs, 2026.pdf', 'Cooking with Herbs', '2026'],
  ['Some Mag/Some Mag Vol. 202212.pdf', 'Some Mag', '2022-12'],
  ['Some Weekly/Some Weekly Vol. 20221215.pdf', 'Some Weekly', '2022-12-15'],
  ['Radio.Times.31.May-06.June.2025.pdf', 'Radio Times', '2025-05-31/2025-06-06'],
  ['Radio.Times.08-14.November.2025.pdf', 'Radio Times', '2025-11-08/2025-11-14'],
  // The year stands beside the end of the range.
  ['31st December - 6th January, 2027.pdf', null, '2026-12-31/2027-01-06'],
  // A part of one digit is no second number, unlike "34.02".
  ['No. 19.2.pdf', null, null, '19.2'],
  ['Vol.3.pdf', null, null, '3'],
  ['#12.pdf', null, null, '12'],
  ['Mag 222015.pdf', 'Mag', null],
  ['Mag 0063.pdf', 'Mag', null, '63'],
  ['byte-magazine-1985-05', 'byte magazine', '1985-05'],
  ['byte-magazine-1985-11', 'byte magazine', '1985-11'],
  ['byte-magazine-1983-04-rescan', 'byte magazine', '1983-04'],
  ['BYTE_Vol_10-01_1985-01_Through_The_Hourglass', 'BYTE', '1985-01', '1', { volume: '10' }],
  ['BYTE_Vol_10-09_1985-09_10th_Anniversary_Issue', 'BYTE', '1985-09', '9', { volume: '10' }],
  // The magazine is named only after the date.
  ['197810_Byte_Magazine_Vol_03-10_Computer_Chess', null, '1978-10', '10', { volume: '3' }],
  // "13-12" is a volume and a number only beside a marker.
  ['1988 12 BYTE 13-12 - Byte Magazine_21640', null, '1988-12'],
  ['1975 09 BYTE 00-01 The Worlds - Byte Magazine_21693', null, '1975-09'],
  // These two print no date at all.
  ['Clarkesworld Magazine Issue 215.epub', 'Clarkesworld Magazine', null, '215'],
  ['Clarkesworld Magazine Issue 200.epub', 'Clarkesworld Magazine', null, '200'],
  ['_Magazines/The Economist/2024-03-16/2024-03-16 - The Economist.pdf', 'The Economist', '2024-03-16'],
  ['_Magazines/The Economist/2024-03/2024-03 - The Economist.pdf', 'The Economist', '2024-03'],
  ['_Magazines/Wired/2024-03-01/2024-03-01 - Wired.pdf', 'Wired', '2024-03-01'],
  ['The Economist [Sat, 16 Mar 2024].epub', 'The Economist', '2024-03-16'],
  ['The New York Times [Wed, 20 Mar, 2024].epub', 'The New York Times', '2024-03-20'],
  ['The Economist [2024-03-16].epub', 'The Economist', '2024-03-16'],
  ['calibre/The Economist/The Economist [Sat, 16 Mar 2024] (412)/The Economist [Sat, 16 Mar 2024] - calibre.epub', 'The Economist', '2024-03-16'],
];

/** Names written to cover the styles that release sites, exports and collectors use. */
const COMMON_NAMES: readonly Row[] = [
  ['MagPi150.pdf', 'MagPi', null, '150'],
  ['Raspberry Pi Official Magazine 151.pdf', 'Raspberry Pi Official Magazine', null, '151'],
  ['Wired/2024/Wired - 2024-03.pdf', 'Wired', '2024-03'],
  ['Wired/2024/Wired 2024-03.pdf', 'Wired', '2024-03'],
  ['Wired/2024/Wired_2024_03.pdf', 'Wired', '2024-03'],
  ['Wired/2024/Wired - March 2024.pdf', 'Wired', '2024-03'],
  ['Wired/2024/Wired - Mar 2024.pdf', 'Wired', '2024-03'],
  // Left open by the plan: 03 can be March or number 3.
  ['Wired/2024/Wired - 03.2024.pdf', 'Wired', null, null, { unclear: 'NN-YYYY' }],
  ['Wired/2024/Wired 03-2024.pdf', 'Wired', null, null, { unclear: 'NN-YYYY' }],
  ['Wired/2024/Wired 202403.pdf', 'Wired', '2024-03'],
  ['Wired/2024/March.pdf', 'Wired', '2024-03'],
  ['Wired/2024/03.pdf', 'Wired', null, null, { unclear: 'YYYY/NN' }],
  ['Wired/2024/Wired 32.03.pdf', 'Wired', null],
  ['Wired/2024-03/issue.pdf', 'Wired', '2024-03'],
  ['Wired/2024-03/Wired.pdf', 'Wired', '2024-03'],
  ['Magazines/Linux Magazine/Linux Magazine 2024-03.pdf', 'Linux Magazine', '2024-03'],
  ['Linux Magazine Issue 280 March 2024.pdf', 'Linux Magazine', '2024-03', '280'],
  ['Linux-Magazine-280-2024-03.pdf', 'Linux Magazine', '2024-03', '280'],
  ['LinuxUser 03-2024.pdf', 'LinuxUser', null, null, { unclear: 'NN-YYYY' }],
  ['ct 2024 No 11.pdf', 'ct', '2024', '11'],
  ["c't Magazin 11-2024.pdf", "c't Magazin", null, null, { unclear: 'NN-YYYY' }],
  ['ct_Heft_11_2024.pdf', 'ct', '2024', '11'],
  // macOS stores a slash in a file name as a colon.
  ["c't 11:2024.pdf", "c't", null, null, { unclear: 'NN-YYYY' }],
  ['Nr. 5:2024.pdf', null, '2024', '5'],
  ['Heft 11.pdf', null, null, '11'],
  ['N° 123.pdf', null, null, '123'],
  ['Numéro 123.pdf', null, null, '123'],
  ['No. 12.pdf', null, null, '12'],
  ['Issue 123.pdf', null, null, '123'],
  ['Mag #123.pdf', 'Mag', null, '123'],
  ['Mag Issue 123 (2024).pdf', 'Mag', '2024', '123'],
  ['Hackspace Magazine 77.pdf', 'Hackspace Magazine', null, '77'],
  ['Wireframe_Issue_80.pdf', 'Wireframe', null, '80'],
  ['HackSpace_77.pdf', 'HackSpace', null, '77'],
  ['2600 Vol 40 No 3 Autumn 2023.pdf', '2600', '2023-10', '3', { volume: '40', label: 'Autumn' }],
  ['2600 - 2023 Autumn.pdf', '2600', '2023-10', null, { label: 'Autumn' }],
  ['2600.pdf', null, null],
  // Without a folder of that name, the 2000 is a year.
  ['Total Film 2000.pdf', 'Total Film', '2000'],
  ['PC Format 64.pdf', 'PC Format', null, '64'],
  ['PC Format 64 - April 2006.pdf', 'PC Format', '2006-04', '64'],
  ['Edge 400.pdf', 'Edge', null, '400'],
  ['Zeit 2024 Nr 12.pdf', 'Zeit', '2024', '12'],
  ['The Economist 2024-03-16.pdf', 'The Economist', '2024-03-16'],
  ['The Economist - 16 Mar 2024.pdf', 'The Economist', '2024-03-16'],
  ['The Economist 16th March 2024.pdf', 'The Economist', '2024-03-16'],
  ['The Economist March 16, 2024.pdf', 'The Economist', '2024-03-16'],
  ['LWN Weekly Edition 2024-03-14.pdf', 'LWN Weekly Edition', '2024-03-14'],
  ['Asimovs Science Fiction 2024 Mar-Apr.epub', 'Asimovs Science Fiction', '2024-03/2024-04'],
  ['Analog Science Fiction and Fact - Jul-Aug 2024.epub', 'Analog Science Fiction and Fact', '2024-07/2024-08'],
  ['Uncanny Magazine Issue 58.epub', 'Uncanny Magazine', null, '58'],
  ['Uncanny Magazine Issue 58 May-June 2024.epub', 'Uncanny Magazine', '2024-05/2024-06', '58'],
  ['Mag 2024-07-08.pdf', 'Mag', '2024-07-08'],
  ['Mag 03-04-2024.pdf', 'Mag', null, null, { unclear: 'NN-NN-YYYY' }],
  ['Mag 13-04-2024.pdf', 'Mag', '2024-04-13'],
  ['Mag 04-13-2024.pdf', 'Mag', '2024-04-13'],
  // Day, month and year in any order.
  ['Mag 04.03.24.pdf', 'Mag', null],
  ['Mag 240304.pdf', 'Mag', null],
  ['Mag 20240304.pdf', 'Mag', '2024-03-04'],
  ['Mag 12.pdf', 'Mag', null, '12'],
  ['Mag 2024.pdf', 'Mag', '2024'],
  ['Mag 2024 Annual.pdf', 'Mag', '2024', null, { special: 'Annual' }],
  ['Mag Collectors Edition.pdf', 'Mag', null, null, { special: 'Collectors Edition' }],
  ['Mag Special Issue 2024.pdf', 'Mag', '2024', null, { special: 'Special Issue' }],
  ['Mag Summer Special 2024.pdf', 'Mag', '2024-07', null, { special: 'Summer Special' }],
  // Christmas is no season, so without a folder it stays in the name.
  ['Mag Christmas 2024.pdf', 'Mag Christmas', '2024'],
  ['Mag Week 12 2024.pdf', 'Mag', '2024-03-18'],
  ['Mag Wk12 2024.pdf', 'Mag', '2024-03-18'],
  ['Mag 2024 Spring.pdf', 'Mag', '2024-04', null, { label: 'Spring' }],
  ['Mag Winter 2024-25.pdf', 'Mag', '2025-01', null, { label: 'Winter' }],
  ['Mag (UK) March 2024.pdf', 'Mag (UK)', '2024-03'],
  ['Mag US/Mag March 2024.pdf', 'Mag US', '2024-03'],
  ['Mag Vol 12 No 3.pdf', 'Mag', null, '3', { volume: '12' }],
  ['Mag v12n3.pdf', 'Mag', null, '3', { volume: '12' }],
  ['Mag Vol 12 No 3 March 2024.pdf', 'Mag', '2024-03', '3', { volume: '12' }],
  // A month and a number, or two numbers.
  ['Mag 12-03.pdf', 'Mag', null],
  ['Spiegel Heft 12 2024.pdf', 'Spiegel', '2024', '12'],
  ['Zeitschrift Marz 2024.pdf', 'Zeitschrift', '2024-03'],
  ['Zeitschrift März 2024.pdf', 'Zeitschrift', '2024-03'],
  ['Zeitschrift Juni 2024.pdf', 'Zeitschrift', '2024-06'],
  ['Zeitschrift Dezember 2024.pdf', 'Zeitschrift', '2024-12'],
  ['Magazine mars 2024.pdf', 'Magazine', '2024-03'],
  ['Magazine décembre 2024.pdf', 'Magazine', '2024-12'],
  ['Magazine janvier 2024.pdf', 'Magazine', '2024-01'],
  ['Revista marzo 2024.pdf', 'Revista', '2024-03'],
  ['Rivista marzo 2024.pdf', 'Rivista', '2024-03'],
  ['Rivista maggio 2024.pdf', 'Rivista', '2024-05'],
  ['Tijdschrift maart 2024.pdf', 'Tijdschrift', '2024-03'],
  ['Revista março 2024.pdf', 'Revista', '2024-03'],
  ['Czasopismo marzec 2024.pdf', 'Czasopismo', '2024-03'],
  ['Czasopismo marca 2024.pdf', 'Czasopismo', '2024-03'],
  ['Журнал март 2024.pdf', 'Журнал', '2024-03'],
  ['Журнал Март 2024 №3.pdf', 'Журнал', '2024-03', '3'],
  ['月刊誌 2024年3月号.pdf', '月刊誌', '2024-03'],
  ['杂志 2024年3月号.pdf', '杂志', '2024-03'],
  ['Mag 3月号 2024.pdf', 'Mag', '2024-03'],
  ['Wired.USA.2024.03.PDF-GRP.pdf', 'Wired USA', '2024-03'],
  ['National.Geographic.UK.March.2024.pdf', 'National Geographic UK', '2024-03'],
  ['PC.Pro.Issue.350.2024-07.pdf', 'PC Pro', '2024-07', '350'],
  ['Mag.2024.03.16.Weekly.PDF.pdf', 'Mag', '2024-03-16'],
  ['Mag March 2024 (True PDF).pdf', 'Mag', '2024-03'],
  ['Mag March 2024 [Digital].pdf', 'Mag', '2024-03'],
  ['Mag March 2024 HQ.pdf', 'Mag', '2024-03'],
  ['Mag March 2024.epub', 'Mag', '2024-03'],
  ['Mag March 2024.epub.pdf', 'Mag', '2024-03'],
  ['Mag 2023 Full Year.pdf', 'Mag', '2023'],
  ['Mag 2023 Complete Collection.zip', 'Mag', '2023'],
  ['Mag Jan-Dec 2023.pdf', 'Mag', '2023-01/2023-12'],
  ['Mag Issue 0.pdf', 'Mag', null, '0'],
  ['Mag Issue 12 Part 2.pdf', 'Mag', null, '12'],
  ['Mag Extra March 2024.pdf', 'Mag', '2024-03', null, { special: 'Extra' }],
  ['Mag Sonderheft 2024.pdf', 'Mag', '2024', null, { special: 'Sonderheft' }],
  ['Mag Hors-série 5.pdf', 'Mag', null, '5', { special: 'Hors-série' }],
  ['Mag Supplement March 2024.pdf', 'Mag', '2024-03', null, { special: 'Supplement' }],
];

describe('readIssuePath', () => {
  describe('names people use', () => readsRows(PUBLISHED_NAMES));
  describe('common styles', () => readsRows(COMMON_NAMES));

  describe('the magazine in the folders', () => {
    readsRows([
      ['Amazing Stories/1928/07/scan', 'Amazing Stories', '1928-07'],
      ['Amazing Stories/1920s/1928/Amazing Stories July', 'Amazing Stories', '1928-07'],
      ['Amazing Stories/1920-1929/Amazing Stories July 1928', 'Amazing Stories', '1928-07'],
      ['Wired/Volume 32/Wired March 2024', 'Wired', '2024-03', null, { volume: '32' }],
      ['Wired/Specials/Wired 2024', 'Wired', '2024', null, { special: null }],
      ['Wired/UK/2018/Wired #1', 'Wired UK', '2018', '1'],
      ['UK/Wired March 2024', 'Wired', '2024-03'],
      ['Magazines/Wired March 2024', 'Wired', '2024-03'],
      ['Zeitschriften/Der Spiegel 2024-03-16', 'Der Spiegel', '2024-03-16'],
      ['Magazines/2024-03-16', null, '2024-03-16'],
      ['The Economist 2024/The Economist - 2024-03-16', 'The Economist', '2024-03-16'],
      ['Wired 2024/Wired #3', 'Wired', '2024', '3'],
      ['Retro Gamer/Retro Gamer 255/Retro Gamer 255', 'Retro Gamer', null, '255'],
      ['Wired [Digital]/Wired March 2024', 'Wired', '2024-03'],
      // Text of the name is never read as a number, a date or a special.
      ['2600/2600 - Spring 2024', '2600', '2024-04', null, { label: 'Spring' }],
      ['Total Film 2000/Total Film 2000 - March 1999', 'Total Film 2000', '1999-03'],
      ['Total Film 2000/Total Film 2000 12', 'Total Film 2000', null, '12'],
      ['PC Format 64/PC Format 64 - April 2006', 'PC Format 64', '2006-04'],
      ['Area 51 Magazine/Area 51 Magazine 12', 'Area 51 Magazine', null, '12'],
      ['1843/1843 - March 2017', '1843', '2017-03'],
      ["c't/c't 2024-11", "c't", '2024-11'],
      ['5280/5280 - March 2024', '5280', '2024-03'],
      ['Fortune 500/Fortune 500 2024', 'Fortune 500', '2024'],
      ['Special Interest Autos/Special Interest Autos 57', 'Special Interest Autos', null, '57'],
      ['N.E.S.T./N.E.S.T. 5', 'N.E.S.T.', null, '5'],
      ['.net/.net 255', '.net', null, '255'],
      ['Amiga Format/AmigaFormat042-Jan93', 'Amiga Format', '1993-01', '42'],
      ['Télérama/TELERAMA_2024_03_16', 'Télérama', '2024-03-16'],
      // Without a folder, small glued numbers belong to the name.
      ['T3 March 2024', 'T3', '2024-03'],
      ['Time Out - December 2024', 'Time Out', '2024-12'],
      ['Wired No. 1950 March 2024', 'Wired', '2024-03', '1950'],
      // A raised digit is the digit that a file name writes for it.
      ['EGM²/EGM2 - 01 - July 1994', 'EGM²', '1994-07', '1'],
      ['EGM2/EGM² - 01 - July 1994', 'EGM2', '1994-07', '1'],
    ]);
  });

  describe('folders that hold a set of issues', () => {
    readsRows([
      ['Wired/Wired 2024 Complete Collection/Wired - March 2024', 'Wired', '2024-03'],
      ['Wired/Wired 2024 Full Year Collection/Wired USA - January 2024', 'Wired', '2024-01'],
      ['Wired/Wired Full Run 1993-2024/Wired 1999-04', 'Wired', '1999-04'],
      ['Wired/Wired 2024 Pack/Wired March', 'Wired', '2024-03'],
      ['Wired/Wired 2024 Collection/Wired 2024 Collection 03 March', 'Wired', '2024-03'],
      ['Wired/Wired Collection/Wired 2024-03', 'Wired', '2024-03'],
      ['Wired/Full Run/Wired 2024-03', 'Wired', '2024-03'],
      ['Wired/Collection/2024-03', 'Wired', '2024-03'],
      ['Wired/Complete Set 2024/Wired March', 'Wired', '2024-03'],
      ['GEO/GEO 2024 Komplette Sammlung/GEO 2024-03', 'GEO', '2024-03'],
      ['GEO/GEO 2024 Collection complète/GEO mars 2024', 'GEO', '2024-03'],
      ['Muy Interesante/Muy Interesante 2024 Colección completa/Muy Interesante marzo 2024', 'Muy Interesante', '2024-03'],
      ['Focus/Focus 2024 Raccolta completa/Focus marzo 2024', 'Focus', '2024-03'],
      ['Огонёк/Огонёк 1950 подшивка/Огонёк 1950 №1', 'Огонёк', '1950', '1'],
      // The words alone, or repeated by the file, are a name.
      ['RUN/RUN 1984-01', 'RUN', '1984-01'],
      ['RUN 1984/RUN 1984-01', 'RUN', '1984-01'],
      ['Set/Set 2024-03', 'Set', '2024-03'],
      ['Vogue/Vogue Collections/Vogue Collections 2024-03', 'Vogue Collections', '2024-03'],
      ['Vogue Collections/Vogue Collections 2024-03', 'Vogue Collections', '2024-03'],
    ]);
  });

  describe('folders that hold a year of issues, with no folder of the magazine above them', () => {
    readsRows([
      ['Wired 2024 Complete Collection/Wired - March 2024', 'Wired', '2024-03'],
      ['Wired 2024 Complete Collection/March', 'Wired', '2024-03'],
      ['Wired 2024 Complete Collection/cover story', 'Wired', '2024'],
      ['Magazines/Wired 2024 Pack/Wired 2024-03', 'Wired', '2024-03'],
      ['Wired Magazine - 2024 Full Year Issues Collection/Wired - March 2024', 'Wired Magazine', '2024-03'],
      ['Wired Full Run 1993-2024/Wired 1999-04', 'Wired', '1999-04'],
      ['Wired Complete Collection 2024/Wired 2024-03', 'Wired', '2024-03'],
      ['Linux-Magazine-2024-Complete-Collection/Linux-Magazine-2024-03', 'Linux Magazine', '2024-03'],
      ['GEO 2024 Komplette Sammlung/GEO 2024-03', 'GEO', '2024-03'],
      ['PC Format 64 2006 Pack/PC Format 64 - April 2006', 'PC Format 64', '2006-04'],
      ['2000 AD 1977-1999 Full Run/2000 AD 1104', '2000 AD', null, '1104'],
      ['T3 2024 Pack/T3 2024-03', 'T3', '2024-03'],
      ['RUN 1984 Complete Collection/RUN 1984-01', 'RUN', '1984-01'],
      ['Magazines 2024 Pack/Time - March 25, 2024', 'Time', '2024-03-25'],
      // Without a year, or with one such word before it, the words are the name.
      ['Wired Complete Collection/Wired 2024-03', 'Wired Complete Collection', '2024-03'],
      ['Vogue Collections 2024/Vogue Collections 2024-03', 'Vogue Collections', '2024-03'],
      ['Vogue Collections 2024 Pack/Vogue Collections 2024-03', 'Vogue Collections', '2024-03'],
    ]);
  });

  describe('folders that hold anything', () => {
    readsRows(
      [
        ...['Unsorted', '_unsorted', '00 Unsorted', 'Various', 'Mixed', 'Inbox', 'Incoming', 'To Sort', 'Zu sortieren', 'temp', 'Misc'],
        ...['Sonstige', 'Verschiedenes', 'Unsortiert', 'Divers', 'Non classé', 'À trier', 'Varios', 'Sin clasificar', 'Varie', 'Da ordinare'],
        ...[
          'Overige',
          'Ongesorteerd',
          'Vários',
          'Różne',
          'Do posortowania',
          'Разное',
          'Несортированное',
          'Övrigt',
          'Usorteret',
          'Sekalaista',
          'Různé',
        ],
      ].map((folder): Row => [`${folder}/Punch 1920-04`, 'Punch', '1920-04']),
    );
    readsRows([
      ['Vogue/Unsorted/2024-03', 'Vogue', '2024-03'],
      ['Magazines/Unsorted/Punch 1920-04', 'Punch', '1920-04'],
    ]);
  });

  describe('dates in the folders', () => {
    readsRows([
      ['Wired/2024/03 - March', 'Wired', '2024-03'],
      ['Wired/2024-03/issue', 'Wired', '2024-03'],
      ['NYT/2026/11/26/NYT 2026-11-26', 'NYT', '2026-11-26'],
      ['NYT/2026/11/26/page', 'NYT', '2026-11-26'],
      ['Wired/2024/Wired 03', 'Wired', null, null, { unclear: 'YYYY/NN' }],
      ['Wired/2024/Wired 14', 'Wired', '2024', '14'],
      ['Wired/2024/Wired 396', 'Wired', '2024', '396'],
      // 2401 may be January 2024, but 2405 is a number that 2000 AD reached in 2024.
      ['Wired/2024/Wired-2401', 'Wired', '2024', '2401'],
      ['2000 AD/2024/2000 AD 2405', '2000 AD', '2024', '2405'],
      ['The New Yorker/2022/The New Yorker January 10', 'The New Yorker', '2022-01-10'],
      ['Wired/2024/Wired Winter', 'Wired', '2024-01', null, { label: 'Winter' }],
      // A whole date in the file wins; half of one that disagrees gives nothing.
      ['Wired/2023/Wired March 2024', 'Wired', '2024-03'],
      ['Wired/2023/Wired 2024', 'Wired', null],
      // Nothing says on which side of New Year the folder's year is.
      ['Wired/1924/Wired Dec-Jan', 'Wired', null],
      // Decades and year ranges give no year.
      ['Wired/1920s/Wired July', 'Wired', null],
      ['Wired/1928-29/Wired July', 'Wired', null],
    ]);
  });

  it.each([
    ['en', '16 March 2024', '2024-03-16'],
    ['en', 'March 16th, 2024', '2024-03-16'],
    ['en', 'Saturday, March 16, 2024', '2024-03-16'],
    ['en', '2024 Mar 16', '2024-03-16'],
    ['de', '16. März 2024', '2024-03-16'],
    ['de', 'Mär 2024', '2024-03'],
    ['fr', 'février 2024', '2024-02'],
    ['fr', '1er août 2024', '2024-08-01'],
    ['es', '16 de marzo de 2024', '2024-03-16'],
    ['it', '16 maggio 2024', '2024-05-16'],
    ['nl', '16 maart 2024', '2024-03-16'],
    ['pt', '16 de março de 2024', '2024-03-16'],
    ['pl', '16 września 2024', '2024-09-16'],
    ['pl', 'wrzesień 2024', '2024-09'],
    ['ru', '16 марта 2024', '2024-03-16'],
    ['ru', 'Сентябрь 2024', '2024-09'],
    ['sv', '16 augusti 2024', '2024-08-16'],
    ['da', '16. marts 2024', '2024-03-16'],
    ['no', '16. desember 2024', '2024-12-16'],
    ['fi', '16. maaliskuuta 2024', '2024-03-16'],
    ['cs', '16. března 2024', '2024-03-16'],
    ['ja', '2024年3月16日', '2024-03-16'],
    ['zh', '2024年12月号', '2024-12'],
  ])('reads a month in %s: %s', (_, text, date) => {
    expect(dateOf(`Wired/Wired ${text}`)).toBe(date);
    expect(typedDate(text)).toBe(date);
  });

  it.each([
    ['2024.03.16', '2024-03-16'],
    ['2024_03_16', '2024-03-16'],
    ['2024 03 16', '2024-03-16'],
    ['20240316', '2024-03-16'],
    ['16.03.2024', '2024-03-16'],
    ['03-16-2024', '2024-03-16'],
    ['202403', '2024-03'],
    ['Oct87', '1987-10'],
    ["Mar '05", '2005-03'],
    ['July-August 1923', '1923-07/1923-08'],
    ['(1952) (Oct-Nov)', '1952-10/1952-11'],
    ['(1952) (Dec-Jan)', '1952-12/1953-01'],
    ['Dec 1923-Jan 1924', '1923-12/1924-01'],
    ['December-January 1924', '1923-12/1924-01'],
    ['8-14 November 2025', '2025-11-08/2025-11-14'],
    ['30 Dec 2024 - 5 Jan 2025', '2024-12-30/2025-01-05'],
    ['2024-12-30 - 2025-01-05', '2024-12-30/2025-01-05'],
    ['2024-W12', '2024-03-18'],
    ['Week 1 2025', '2024-12-30'],
    ['KW 12 2024', '2024-03-18'],
    // A day that does not exist leaves the month.
    ['31 April 2024', '2024-04'],
    // No real or no single date.
    ['2024-02-30', null],
    ['Week 53 2024', null],
    ['16 March 2024 - 2023-05', null],
    ['2024_12_16-03-2024', null],
    ['2024-12-16 16-03-2024', null],
    ['2023 12 16.12.2024', null],
    ['2024_12_16-12-2024', '2024-12-16'],
    ['2024-03 16-03-2024', '2024-03-16'],
    ['2023-2024', null],
    ['2023-24', null],
    ['1.5-2024', null],
    ['17993', null],
  ])('reads %s', (text, date) => {
    expect(dateOf(`Wired/Wired ${text}`)).toBe(date);
  });

  describe('numbers', () => {
    readsRows([
      ['Wired/Wired No 17', 'Wired', null, '17'],
      ['Wired/Wired Nº 17 2024', 'Wired', '2024', '17'],
      ['Wired/Wired Ausgabe 17', 'Wired', null, '17'],
      ['Wired/Wired Nr. 5:2024', 'Wired', '2024', '5'],
      ['Wired/Wired Nr. 7-8:2024', 'Wired', '2024', '7-8'],
      ['Wired/Wired 07-08 2024', 'Wired', '2024', '7-8'],
      ['Wired/Wired v5n3', 'Wired', null, '3', { volume: '5' }],
      ['Wired/Wired Vol. 10-01', 'Wired', null, '1', { volume: '10' }],
      ['Wired/Wired 10-01', 'Wired', null],
      ['Wired/Wired Issue 34.5', 'Wired', null, '34.5'],
      ['Wired/Wired Vol. 285', 'Wired', null, '285'],
      ['Wired/Wired Vol. 285 2013', 'Wired', '2013', '285'],
      // A date says which issue it is, so the volume stays one.
      ['Wired/Wired Vol. 285 March 2013', 'Wired', '2013-03', null, { volume: '285' }],
      ['Wired/Wired Vol. 285 2013-03', 'Wired', '2013-03', null, { volume: '285' }],
      ['Punch/Punch, Vol. 1, July 17, 1841', 'Punch', '1841-07-17', null, { volume: '1' }],
      ['Wired/Wired 396 (March 2024)', 'Wired', '2024-03', '396'],
      ['Wired/Wired 第12期', 'Wired', null, '12'],
      // Two numbers before the month are two days when the issue's number is known, and else the number and the day.
      ['Internazionale/Internazionale N.1554 - 15 21 Marzo 2024', 'Internazionale', '2024-03-15/2024-03-21', '1554'],
      ["L'Espresso/L'Espresso 11 15 Marzo 2024", "L'Espresso", '2024-03-15', '11'],
      ['Wired/Wired N.1554 - 21 15 Marzo 2024', 'Wired', '2024-03-15', '1554'],
      // The year says which of the two is the number.
      ['Wired/Wired 11-2024 (May 2024)', 'Wired', '2024-05', '11'],
      // A number above 1800 without a date can be a year.
      ['Wired/Wired No. 1950', 'Wired', null],
      ['Wired/Wired No. 1950 March 2024', 'Wired', '2024-03', '1950'],
    ]);
  });

  describe('specials and labels', () => {
    readsRows([
      ['Amazing Stories/Amazing Stories Quarterly Fall 1928', 'Amazing Stories', '1928-10', null, { special: 'Fall Quarterly' }],
      ['Wired/Wired Summer Special 2024', 'Wired', '2024-07', null, { special: 'Summer Special' }],
      ['Wired/Wired Annual 2024', 'Wired', '2024', null, { special: 'Annual' }],
      ["Wired/Wired Collector's Edition 2024", 'Wired', '2024', null, { special: "Collector's Edition" }],
      ['Spiegel/Spiegel Sonderheft 3 2024', 'Spiegel', '2024', '3', { special: 'Sonderheft' }],
      ['Le Monde/Le Monde Hors-série 2024-03', 'Le Monde', '2024-03', null, { special: 'Hors-série' }],
      ['Wired/Wired 2024-03 Special Effects in Film', 'Wired', '2024-03'],
      ['Wired/Wired 2024-03 The AI Issue', 'Wired', '2024-03'],
      ['Wired/Wired Autumn 2024', 'Wired', '2024-10', null, { label: 'Autumn' }],
      ['Wired/Wired Winter 2023-2024', 'Wired', '2024-01', null, { label: 'Winter' }],
      ['Wired/Wired Q3 2024', 'Wired', '2024-07', null, { label: 'Q3' }],
    ]);
  });

  it.each([
    ['byo/2024-03/issue', 'byo 2024-03'],
    ['National Geographic/2024/03 - March', 'National Geographic 2024 03 - March'],
    ['Wired/Wired_March_2024_[Digital]', 'Wired March 2024'],
    ['Radio Times/Radio.Times.08-14.November.2025.True.PDF', 'Radio Times 08-14 November 2025'],
    ['Wired/March 2024.pdf', 'Wired March 2024'],
    ['Wired/Wired.pdf', 'Wired'],
    ['Wired/2024/Wired #3', 'Wired #3'],
    ['Wired/1920s/1928/07', 'Wired 1928 07'],
    ['...', 'Untitled'],
    ['', 'Untitled'],
  ])('titles %s', (path, title) => {
    expect(readIssuePath(path).title).toBe(title);
  });

  it('keeps titles within a thousand characters', () => {
    const { title } = readIssuePath(`Wired/2024-03 ${'cover story '.repeat(300)}`);
    expect(title.length).toBeGreaterThan(900);
    expect(title.length).toBeLessThanOrEqual(1000);
  });

  it('takes the name of the magazine from the caller', () => {
    const reading = readIssuePath('Downloads/new/Total Film 2000 - 12', { seriesName: 'Total Film 2000' });
    expect(summary(reading)).toMatchObject({ seriesName: 'Total Film 2000', number: '12', date: null });
    expect(readIssuePath('Downloads/2024-03', { seriesName: 'Wired' })).toMatchObject({ seriesName: 'Wired', title: 'Wired 2024-03' });
    expect(readIssuePath('Wired/Wired 2024-03', { seriesName: ' ' }).seriesName).toBe('Wired');
  });

  it('follows the answers of the magazine', () => {
    const path = 'Amazing Stories/Amazing Stories 07-1928';
    expect(dateOf(path)).toBeNull();
    expect(dateOf(path, { naming: { 'NN-YYYY': 'month' } })).toBe('1928-07');
    expect(readIssuePath(path, { naming: { 'NN-YYYY': 'issue' } })).toMatchObject({ number: '7', twoWay: { applied: 'issue' } });
    expect(dateOf(path, { naming: { 'YYYY-NN': 'month' } })).toBeNull();
  });

  it('gives both readings of a name that can be read two ways', () => {
    const month = { date: { date: '2024-03-01', precision: 'month', endDate: null }, number: null };
    const issue = { date: { date: '2024-01-01', precision: 'year', endDate: null }, number: '3' };
    expect(readIssuePath('Wired/Wired 03-2024').twoWay).toMatchObject({
      shape: 'NN-YYYY',
      token: '03',
      readings: { month, issue },
      applied: null,
    });
    expect(readIssuePath('Wired/Wired 2024-03').twoWay).toMatchObject({ shape: 'YYYY-NN', readings: { month, issue }, applied: 'month' });
    expect(readIssuePath('Wired/Wired March 2024').twoWay).toBeNull();
    // One date whichever number is the month.
    expect(readIssuePath('Wired/Wired 03-03-2024')).toMatchObject({ date: { date: '2024-03-03' }, twoWay: null });
  });
});

describe('settleIssueShapes', () => {
  const settle = (names: string[], naming?: IssueNaming) => {
    const readings = names.map((name) => readIssuePath(`Wired/${name}`));
    const decisions = settleIssueShapes(readings, naming);
    return { decisions, dates: readings.map((reading) => dateText(applyIssueNaming(reading, decisions).date)) };
  };

  it.each<[string, string[], IssueNameShape, number, string | null, string | null, (string | null)[]]>([
    ['leaves 07-1928 open', ['Wired 07-1928', 'Wired 08-1928'], 'NN-YYYY', 2, null, null, [null, null]],
    [
      'takes two names as proof of issues',
      ['Wired 07-1928', 'Wired 15-1928', 'Wired 20-1929'],
      'NN-YYYY',
      1,
      'issue',
      'names',
      ['1928', '1928', '1929'],
    ],
    ['takes 13-1928 after 12-1928 as proof of issues', ['Wired 12-1928', 'Wired 13-1928'], 'NN-YYYY', 1, 'issue', 'names', ['1928', '1928']],
    ['takes no proof from 13-1928 alone', ['Wired 07-1928', 'Wired 13-1928', 'Wired 12-1927'], 'NN-YYYY', 2, null, null, [null, '1928', null]],
    [
      'counts one issue in two files once',
      ['Wired 07-1928', 'Wired 15-1928.pdf', 'Wired 15-1928.epub'],
      'NN-YYYY',
      1,
      null,
      null,
      [null, '1928', '1928'],
    ],
    [
      'reads a number beside the month as proof of months',
      ['Wired 07-1928', 'Wired 28 08-1928'],
      'NN-YYYY',
      1,
      'month',
      'names',
      ['1928-07', '1928-08'],
    ],
    ['takes 2024-03 as a month', ['Wired 2024-03'], 'YYYY-NN', 1, 'month', 'usual', ['2024-03']],
    [
      'takes 2024-03 as an issue beside 2024-26 and 2024-27',
      ['Wired 2024-03', 'Wired 2024-26', 'Wired 2024-27'],
      'YYYY-NN',
      1,
      'issue',
      'names',
      ['2024', '2024', '2024'],
    ],
    [
      'leaves the months to one odd name',
      ['Wired 2022-01', 'Wired 2022-12', 'Wired 2015-20 Index'],
      'YYYY-NN',
      2,
      'month',
      'usual',
      ['2022-01', '2022-12', '2015'],
    ],
    [
      'takes months as proven beside one odd name',
      ['Wired 07-1928', 'Wired 28 08-1928', 'Wired 20-1915'],
      'NN-YYYY',
      1,
      'month',
      'names',
      ['1928-07', '1928-08', '1915'],
    ],
    ['leaves a number below a year open', ['2024/Wired 03'], 'YYYY/NN', 1, null, null, [null]],
    ['settles a number below a year', ['2024/Wired 03', '2024/Wired 14', '2024/Wired 15'], 'YYYY/NN', 1, 'issue', 'names', ['2024', '2024', '2024']],
    ['leaves 03-12-1927 open', ['Wired 03-12-1927'], 'NN-NN-YYYY', 1, null, null, [null]],
    ['reads the day first', ['Wired 03-12-1927', 'Wired 17-12-1927'], 'NN-NN-YYYY', 1, 'day-first', 'names', ['1927-12-03', '1927-12-17']],
    ['reads the month first', ['Wired 03-12-1927', 'Wired 12-17-1927'], 'NN-NN-YYYY', 1, 'month-first', 'names', ['1927-03-12', '1927-12-17']],
    [
      'stays open with proof both ways',
      ['Wired 03-12-1927', 'Wired 17-12-1927', 'Wired 12-17-1927'],
      'NN-NN-YYYY',
      1,
      null,
      null,
      [null, '1927-12-17', '1927-12-17'],
    ],
    ['takes 1923-07-08 as a day', ['Wired 1923-07-08'], 'YYYY-NN-NN', 1, 'day', 'usual', ['1923-07-08']],
    ['reads days as proof of days', ['Wired 1923-07-08', 'Wired 1923-07-15'], 'YYYY-NN-NN', 1, 'day', 'names', ['1923-07-08', '1923-07-15']],
  ])('%s', (_, names, shape, count, answer, by, dates) => {
    const settled = settle(names);
    expect(settled.decisions).toEqual([{ shape, count, answer, by }]);
    expect(settled.dates).toEqual(dates);
  });

  describe('names that count to the same number every year', () => {
    const issues = (years: Record<number, number[]>) =>
      Object.entries(years).flatMap(([year, numbers]) => numbers.map((number) => `Wired ${year}-${number}`));

    it.each<[string, Record<number, number[]>]>([
      ['a quarterly', { 2023: [1, 2, 3, 4], 2024: [1, 2, 3, 4] }],
      ['one issue each half year', { 2021: [1, 2], 2022: [1, 2], 2023: [1, 2] }],
      ['one issue every other month', { 2023: [1, 2, 3, 4, 5, 6], 2024: [1, 2, 3, 4, 5, 6] }],
      ['a first and a last year cut short', { 2021: [3, 4], 2022: [1, 2, 3, 4], 2023: [1, 2, 3, 4], 2024: [1] }],
    ])('asks about %s', (_, years) => {
      const names = issues(years);
      expect(settle(names)).toEqual({ decisions: [{ shape: 'YYYY-NN', count: names.length, answer: null, by: null }], dates: names.map(() => null) });
    });

    it.each<[string, Record<number, number[]>]>([
      ['one year alone', { 2024: [1, 2, 3, 4] }],
      ['one whole year and a part of the next', { 2023: [1, 2, 3, 4], 2024: [1, 2] }],
      ['a hole', { 2022: [1, 2, 3, 4], 2023: [1, 2, 4], 2024: [1, 2, 3, 4] }],
      ['a short year between the others', { 2021: [1, 2, 3, 4], 2022: [1, 2], 2023: [1, 2, 3, 4] }],
      ['an end that is neither the start nor the end of a year', { 2022: [2, 3], 2023: [1, 2, 3, 4], 2024: [1, 2, 3, 4] }],
      ['a number above the others', { 2022: [1, 2, 3, 4], 2023: [1, 2, 3, 4], 2024: [1, 2, 3, 4, 5] }],
      ['more than six', { 2023: [1, 2, 3, 4, 5, 6, 7], 2024: [1, 2, 3, 4, 5, 6, 7] }],
      ['one issue a year', { 2022: [1], 2023: [1], 2024: [1] }],
      ['one odd name', { 2015: [20], 2023: [1, 2, 3, 4], 2024: [1, 2, 3, 4] }],
    ])('keeps the months with %s', (_, years) => {
      expect(settle(issues(years)).decisions).toMatchObject([{ answer: 'month', by: 'usual' }]);
    });

    it('asks nothing that a person or another name has answered', () => {
      const names = issues({ 2023: [1, 2, 3, 4], 2024: [1, 2, 3, 4] });
      expect(settle(names, { 'YYYY-NN': 'issue' }).decisions).toMatchObject([{ answer: 'issue', by: 'person' }]);
      expect(settle([...names, 'Wired 28 2024-03']).decisions).toMatchObject([{ answer: 'month', by: 'names' }]);
    });
  });

  it('opens 1923-07-08 when the magazine also has names like 1923-09', () => {
    const names = ['Wired 1923-07-08', 'Wired 1923-09', 'Wired 1923-12-01', 'Wired 1924-05-07'];
    expect(settle(names)).toEqual({
      decisions: [
        { shape: 'YYYY-NN', count: 1, answer: 'month', by: 'usual' },
        { shape: 'YYYY-NN-NN', count: 3, answer: null, by: null },
      ],
      dates: [null, '1923-09', null, null],
    });
    expect(settle(names, { 'YYYY-NN-NN': 'months' }).dates).toEqual(['1923-07/1923-08', '1923-09', '1923-12/1924-01', '1924-05/1924-07']);
  });

  it('puts the answer of a person above proof, but not above what a name can only mean', () => {
    const { decisions, dates } = settle(['Wired 07-1928', 'Wired 13-1928'], { 'NN-YYYY': 'month' });
    expect(decisions).toEqual([{ shape: 'NN-YYYY', count: 1, answer: 'month', by: 'person' }]);
    expect(dates).toEqual(['1928-07', '1928']);
  });

  it('asks nothing about 2023-24 and takes no proof from it', () => {
    expect(settle(['Wired 2023-24'])).toEqual({ decisions: [], dates: [null] });
    expect(settle(['Wired 2023-24', 'Wired 2023-03']).dates).toEqual([null, '2023-03']);
    expect(settle(['Wired 2023-24', 'Wired 2023-25']).dates).toEqual(['2023', '2023']);
    expect(settle(['Wired 2023-24', 'Wired 2023-30'])).toEqual({ decisions: [], dates: [null, '2023'] });
  });

  it('ignores an answer that the shape does not allow', () => {
    expect(settle(['Wired 07-1928'], { 'NN-YYYY': 'day' }).decisions).toEqual([{ shape: 'NN-YYYY', count: 1, answer: null, by: null }]);
  });

  it('gives nothing for names that are clear', () => {
    expect(settle(['Wired July 1928', 'Wired 57', 'Wired'])).toEqual({ decisions: [], dates: ['1928-07', null, null] });
  });
});

describe('applyIssueNaming', () => {
  it('keeps nothing of an unclear number, and what is certain beside it', () => {
    const open = [{ shape: 'YYYY-NN' as const, count: 1, answer: null, by: null }];
    expect(applyIssueNaming(readIssuePath('Wired/Wired Special 2024-03'), open)).toMatchObject({
      date: null,
      number: null,
      label: 'Special',
      special: true,
      title: 'Wired Special 2024-03',
      twoWay: { applied: null },
    });
  });

  it('moves the number with the answer', () => {
    const decision = { shape: 'YYYY-NN' as const, count: 1, by: 'person' as const };
    const reading = readIssuePath('Wired/Wired Vol 12 2024-03');
    expect(summary(applyIssueNaming(reading, [{ ...decision, answer: 'issue' }]))).toMatchObject({ date: '2024', number: '3', volume: '12' });
    expect(summary(applyIssueNaming(reading, [{ ...decision, answer: 'month' }]))).toMatchObject({ date: '2024-03', number: null, volume: '12' });
  });

  it('leaves other shapes alone', () => {
    const reading = readIssuePath('Wired/Wired 2024-03');
    expect(applyIssueNaming(reading, [{ shape: 'NN-YYYY', count: 1, answer: 'issue', by: 'person' }])).toBe(reading);
    expect(applyIssueNaming(reading, [])).toBe(reading);
  });
});

describe('parseIssueDate', () => {
  it.each([
    ['Jul 1928', '1928-07'],
    ['July 1928', '1928-07'],
    ['1928-07', '1928-07'],
    ['07/1928', '1928-07'],
    ['July-August 1923', '1923-07/1923-08'],
    ['Dec 1923-Jan 1924', '1923-12/1924-01'],
    ['Dec 15, 1930', '1930-12-15'],
    ['15 Dec 1930', '1930-12-15'],
    ['1930-12-15', '1930-12-15'],
    ['1928', '1928'],
    ['8-14 Nov 2025', '2025-11-08/2025-11-14'],
    ['May 11 & 18, 2026', '2026-05-11/2026-05-18'],
    ['Okt. 1928', '1928-10'],
    ['MÄRZ 1928', '1928-03'],
    ['marz 1928', '1928-03'],
    ['out 1928', '1928-10'],
    ['mag 1928', '1928-05'],
    ['3 March 2024', '2024-03-03'],
    ['13/12/1927', '1927-12-13'],
    ['12/13/1927', '1927-12-13'],
    ['03/03/1927', '1927-03-03'],
    [' 1928-07 ', '1928-07'],
    ['March 1731', '1731-03'],
    ['1799', '1799'],
    ['1731-03-05', '1731-03-05'],
  ])('reads %s', (text, date) => {
    expect(typedDate(text)).toBe(date);
  });

  it.each([
    '',
    'foo',
    '12',
    'July',
    'July 28',
    '03/12/1927',
    '2024-13',
    '2024-02-30',
    '31 April 2024',
    '1928-1929',
    '1928-29',
    '0999',
    '2200',
    'July 1928 or so',
    'No 5 2024',
    'Sunday, 16 March 2024',
    'July 1928 August 1930',
    'Fall 1928',
    `July 1928${' '.repeat(50)}${'x'.repeat(100)}`,
  ])('is not sure about "%s"', (text) => {
    expect(parseIssueDate(text)).toBeNull();
  });
});

describe('parseIssueNumber', () => {
  it.each([
    ['57', '57', null],
    ['7-8', '7', '8'],
    ['No. 57', '57', null],
    ['Nr. 7-8', '7', '8'],
    ['#7', '7', null],
    ['N° 5', '5', null],
    ['07/08', '7', '8'],
    ['34.5', '34.5', null],
    ['007', '7', null],
    ['0', '0', null],
    [' 57 ', '57', null],
  ])('reads %s', (text, number, numberEnd) => {
    expect(parseIssueNumber(text)).toEqual({ number, numberEnd });
  });

  it.each(['', 'abc', '8-7', '7-7', '1-2-3', '-5', '5.', '1e5', '12a', 'Vol. 5', '9'.repeat(SERIES_INDEX_MAX_LENGTH + 1)])('refuses "%s"', (text) => {
    expect(parseIssueNumber(text)).toBeNull();
  });
});

describe('untrusted names and large magazines', () => {
  const fill = (part: string, size: number) => part.repeat(Math.ceil(size / part.length)).slice(0, size);
  const hostileParts = ['0', '(', '[a', '2024-', '1.', 'May-', '1 March ', 'Vol 1 No ', 'a/', ' -_. ', 'No 1 15 21 ', '2024 12 16 ', 'a²'];
  const hostile = hostileParts.map((part) => fill(part, 4096));

  /**
   * This thread's CPU time in milliseconds. The process-wide figure also counts the test files running beside this one.
   * Other work on the machine can still slow a round down, so a slow one gets a few more tries.
   */
  function cpuTime(work: () => void, limit: number): number {
    let quickest = Infinity;
    for (let round = 0; round < 5 && quickest >= limit; round++) {
      const start = process.threadCpuUsage();
      work();
      const { user, system } = process.threadCpuUsage(start);
      quickest = Math.min(quickest, (user + system) / 1000);
    }
    return quickest;
  }

  // A fixed limit in milliseconds depends on the machine: shared CI runners took 50 to 120 ms for what a laptop reads in 5.
  // The parsers cut names at 1000 characters, ten times the short ones here. So linear work takes up to ten times as long
  // on the long names, and quadratic work up to a hundred times. The limit of thirty sits well clear of both.
  it('reads hostile names in about the time short ones take', () => {
    const read = (names: string[]) => () => {
      for (const name of names) {
        readIssuePath(name);
        parseIssueDate(name);
        parseIssueNumber(name);
      }
    };
    const readShort = read(hostileParts.map((part) => fill(part, 100)));
    const readLong = read(hostile);
    readShort();
    readLong();
    const budget = Math.max(cpuTime(readShort, 0), 1) * 30;
    expect(cpuTime(readLong, budget)).toBeLessThan(budget);
  });

  it('never throws and gives only what can be stored', () => {
    const odd = [
      '',
      '/',
      '//',
      '.',
      '.pdf',
      '..',
      '(',
      '[]',
      '\0',
      '\ud800',
      '#',
      '№',
      '年',
      '0',
      '00',
      '-1',
      'Vol',
      'No.',
      'Vol. .',
      "'",
      "'24",
      '2024/',
      '/2024',
    ];
    const parts = ['2024', '03', 'March', 'Vol', 'No.', '-', '[', ')', 'Week', 'Q1', 'Special', '年', '99999999999999999999'];
    const pairs = parts.flatMap((first) => parts.flatMap((second) => [`${first}${second}`, `${first} ${second}`, `${first}/${second}`]));
    for (const name of [...odd, ...pairs, ...hostile]) {
      for (const path of [name, `Wired/${name}`, `${name}/issue`]) {
        const reading = readIssuePath(path);
        expect(reading.title).not.toBe('');
        expect(reading.title.length).toBeLessThanOrEqual(1000);
        expect(reading.label?.length ?? 0).toBeLessThanOrEqual(ISSUE_LABEL_MAX_LENGTH);
        for (const value of [reading.number, reading.numberEnd, reading.volume]) expect(value === null || isValidSeriesIndex(value)).toBe(true);
        for (const day of [reading.date?.date, reading.date?.endDate]) {
          if (day) expect(new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10)).toBe(day);
        }
        applyIssueNaming(reading, settleIssueShapes([reading]));
      }
      parseIssueDate(name);
      parseIssueNumber(name);
    }
  });

  // Quadratic work over the names of one magazine would take sixteen times as long for four times the issues.
  it('reads and settles four times the issues of a daily newspaper in about four times the time', () => {
    const namesOf = (days: number) =>
      Array.from({ length: days }, (_, day) => {
        const [year, month, date] = new Date(Date.UTC(1900, 0, 1 + day)).toISOString().slice(0, 10).split('-');
        return `Daily News/${year}/${month}/Daily News ${date}-${month}-${year}`;
      });
    const [tenYears, fortyYears] = [namesOf(3_650), namesOf(14_600)];
    let readings: IssueNameReading[] = [];
    const settle = (names: string[]) => () => {
      const read = names.map((name) => readIssuePath(name));
      const decisions = settleIssueShapes(read);
      readings = read.map((reading) => applyIssueNaming(reading, decisions));
    };

    const few = cpuTime(settle(tenYears), 0);
    const many = cpuTime(settle(fortyYears), few * 10);

    expect(readings.filter((reading) => reading.date?.precision === 'day')).toHaveLength(14_600);
    expect(many).toBeLessThan(few * 10);
  }, 120_000);
});
