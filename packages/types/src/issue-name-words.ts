/**
 * The words `issue-name.ts` knows, in the languages it reads: English, German, French, Spanish, Italian, Dutch,
 * Portuguese, Polish, Russian, Swedish, Danish, Norwegian, Finnish and Czech. Every list is compared after
 * `foldWord`, so one spelling covers its accented and capitalised forms.
 */

const LETTERS_WITHOUT_A_PLAIN_FORM: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ı: "i" };

/** Lower case, without accents and apostrophes: "März" and "marz", "c't" and "CT" compare equal. */
export function foldWord(text: string): string {
  const lower = text.toLowerCase();
  if (/^[a-z0-9]*$/.test(lower)) return lower;
  return lower
    .normalize("NFD")
    .replace(/[\p{M}'’ʼ]/gu, "")
    .replace(/[ßæœøłđı]/g, (letter) => LETTERS_WITHOUT_A_PLAIN_FORM[letter] ?? letter)
    .normalize("NFC");
}

function wordSet(...lists: string[]): ReadonlySet<string> {
  return new Set(lists.flatMap((list) => list.split(" ")).map(foldWord));
}

function wordNumbers(rows: Record<number, string>): ReadonlyMap<string, number> {
  return new Map(Object.entries(rows).flatMap(([value, words]) => words.split(" ").map((word) => [foldWord(word), Number(value)] as const)));
}

export const MONTHS = wordNumbers({
  1: "january jan januar jänner jaenner janvier janv enero ene gennaio januari janeiro styczeń stycznia sty январь января янв tammikuu tammikuun tammikuuta tammi leden ledna",
  2: "february feb februar feber février févr fév febrero febbraio febbr februari fevereiro fev luty lutego lut февраль февраля фев февр helmikuu helmikuun helmikuuta helmi únor února",
  3: "march mar märz maerz mrz mars marzo maart mrt março marts marzec marca март марта мар maaliskuu maaliskuun maaliskuuta maalis březen března",
  4: "april apr avril avr abril abr aprile kwiecień kwietnia kwi апрель апреля апр huhtikuu huhtikuun huhtikuuta huhti duben dubna",
  5: "may mai mayo maggio mei maio maj maja май мая toukokuu toukokuun toukokuuta touko květen května",
  6: "june jun juni juin junio giugno giu junho czerwiec czerwca cze июнь июня июн kesäkuu kesäkuun kesäkuuta červen června",
  7: "july jul juli juillet juil julio luglio lug julho lipiec lipca июль июля июл heinäkuu heinäkuun heinäkuuta heinä červenec července",
  8: "august aug août agosto ago augustus augusti sierpień sierpnia август августа авг elokuu elokuun elokuuta srpen srpna",
  9: "september sep sept septembre septiembre setiembre settembre sett setembro wrzesień września wrz сентябрь сентября сен сент syyskuu syyskuun syyskuuta syys září",
  10: "october oct oktober okt octobre octubre ottobre ott outubro październik października октябрь октября окт lokakuu lokakuun lokakuuta loka říjen října",
  11: "november nov novembre noviembre novembro listopad listopada listopadu ноябрь ноября ноя нояб marraskuu marraskuun marraskuuta marras",
  12: "december dec dezember dez décembre déc diciembre dic dicembre dezembro desember grudzień grudnia gru декабрь декабря дек joulukuu joulukuun joulukuuta prosinec prosince",
});

/**
 * Short month names that are also everyday words: "PC Mag 2024", "Time Out 2024", "Next Gen 2024". They count
 * only between a day and a year, or in a range with another month.
 */
export const DOUBTFUL_MONTHS = wordNumbers({
  1: "gen",
  5: "mag",
  6: "kesä",
  7: "lip",
  8: "sie elo",
  9: "set",
  10: "out paź",
  11: "lis",
  12: "des joulu",
});

/** "Marca" is a Spanish newspaper before it is the Polish "of March", so it is no month at the start of a name. */
export const NAMES_THAT_LOOK_LIKE_MONTHS = wordSet("marca");

/** Seasons by the month they are filed under. */
export const SEASONS = wordNumbers({
  1: "winter hiver invierno inverno zima зима vinter talvi",
  4: "spring frühling fruehling frühjahr fruehjahr printemps primavera lente voorjaar wiosna весна forår kevät jaro",
  7: "summer sommer été verano verão zomer lato лето sommar léto",
  10: "autumn fall herbst automne otoño autunno outono herfst jesień осень höst høst efterår syksy podzim",
});

/** Season words that are also something else ("Real Estate 2024"). They count only right after the magazine's name. */
export const DOUBTFUL_SEASONS = wordNumbers({ 4: "vår", 7: "estate" });

export const WEEK_WORDS = wordSet("week wk woche kw semaine semana settimana vecka uge uke tydzień týden viikko неделя");

export const WEEKDAYS: ReadonlyMap<string, number> = new Map(
  [
    "sunday monday tuesday wednesday thursday friday saturday",
    "sun mon tue wed thu fri sat",
    "sonntag montag dienstag mittwoch donnerstag freitag samstag",
    "dimanche lundi mardi mercredi jeudi vendredi samedi",
    "domingo lunes martes miércoles jueves viernes sábado",
    "domenica lunedì martedì mercoledì giovedì venerdì sabato",
    "zondag maandag dinsdag woensdag donderdag vrijdag zaterdag",
    "niedziela poniedziałek wtorek środa czwartek piątek sobota",
    "воскресенье понедельник вторник среда четверг пятница суббота",
    "söndag måndag tisdag onsdag torsdag fredag lördag",
    "søndag mandag tirsdag onsdag torsdag fredag lørdag",
    "sunnuntai maanantai tiistai keskiviikko torstai perjantai lauantai",
    "neděle pondělí úterý středa čtvrtek pátek sobota",
  ].flatMap((week) => week.split(" ").map((day, index) => [foldWord(day), index] as const)),
);

export const ORDINAL_ENDINGS = wordSet("st nd rd th er ère re e ème º ª");
/** Words inside a written date: "16 de marzo de 2024". */
export const DATE_FILLERS = wordSet("de del of di du den");
/** Words between the two ends of a range: "8 to 14 May". */
export const RANGE_WORDS = wordSet("and und et y e en og och i и to bis au al tot till til do until");

export const VOLUME_MARKERS = wordSet("vol vols volume volumen v jahrgang jg jaargang årgang årgång tome tomo том ročník rocznik vuosikerta");
export const ISSUE_MARKERS = wordSet(
  "# № n° nº issue issues iss no nos nr nrs nro num number numbers numero numéro número nummer numer heft hefte fascicolo fasc zeszyt номер выпуск вып číslo",
  "edition edición edizione edição editie ausgabe ausg uitgave utgave udgave wydanie",
);
/** Markers that also stand before a year: "Edition 2024" is the one of 2024, not number 2024. */
export const EDITION_MARKERS = wordSet("edition edición edizione edição editie ausgabe ausg uitgave utgave udgave wydanie");

/** A special wherever it stands. */
export const SPECIAL_WORDS = wordSet(
  "supplement supplements sonderheft sonderhefte sonderausgabe sonderausgaben sondernummer beilage beilagen jahrbuch jahrbücher",
  "supplément suppléments suplemento suplementos anuario supplemento supplementi annuario bijlage bijlagen jaarboek",
  "dodatek спецвыпуск спецвыпуски приложение bilaga bilagor bilag årsbok årbok årbog specialnummer særnummer tillæg erikoisnumero",
  "příloha ročenka 増刊 別冊 特刊 별책",
);
/** Special only where no sentence goes on: "Summer Special", not "Special Effects". */
export const DOUBTFUL_SPECIAL_WORDS = wordSet(
  "special specials annual annuals yearbook yearbooks extra extras spezial spécial spéciale spéciaux",
  "especial especiales especiais speciale speciali specjalny specjalne specjalna liite",
);
/** Special only as a pair: "hors série", "collector's edition". */
export const SPECIAL_PAIRS: readonly (readonly [ReadonlySet<string>, ReadonlySet<string>])[] = [
  [wordSet("hors"), wordSet("série séries")],
  [wordSet("collector collectors"), wordSet("edition editions issue")],
];
/** Words that belong to a special keyword: "Special Issue", "Special Edition". */
export const SPECIAL_COMPANIONS = wordSet("issue issues edition editions ausgabe heft editie edición edizione edição");
/** Specials that count themselves, so "Sonderheft 3/2024" is number 3 like "Heft 3/2024". */
export const NUMBERED_SPECIALS = wordSet("sonderheft sonderausgabe sondernummer specialnummer særnummer erikoisnumero");
/** A quarterly beside a regular magazine is a special; on its own the word is part of a name. */
export const QUARTERLY_WORDS = wordSet("quarterly trimestriel trimestral trimestrale kwartalnik");

/** Folders that hold magazines and name none. */
export const CONTAINER_WORDS = wordSet(
  "magazine magazines magazin magazyn magazyny mag mags emagazines periodical periodicals newspaper newspapers journal journals",
  "zeitschrift zeitschriften zeitung zeitungen magazinen periódico periódicos revista revistas periodico periodici rivista riviste giornale giornali",
  "revue revues journaux jornal jornais tijdschrift tijdschriften krant kranten czasopismo czasopisma gazeta gazety журнал журналы газета газеты",
  "tidning tidningar tidskrift tidskrifter tidsskrift tidsskrifter avis aviser blad blade lehti lehdet aikakauslehti aikakauslehdet",
  "časopis časopisy noviny 杂志 雑誌 雜誌 新聞 报纸 잡지 신문 calibre library bibliothek books ebooks comics downloads",
);
/** Words that may stand beside a container word: "My Magazines", "Magazines & Newspapers". */
export const CONTAINER_HELPERS = wordSet(
  "the my our all old new other misc and und et y e en og och i и meine mes mis le miei digital english pdf pdfs epub epubs",
);
const COLLECTIONS = [
  "collection collections sammlung sammlungen kollektion colección colecciones collezione collezioni raccolta raccolte collectie collecties verzameling",
  "coleção coleções kolekcja kolekcje коллекция подшивка samling samlingar samlinger kokoelma sbírka",
];
/** Folders that sort files and say nothing about an issue: those of one magazine, and those where files wait for a place. */
export const SORTING_WORDS = wordSet(
  "issue issues back ausgaben hefte numeros numéros archive archives archiv archivio archivo pdf pdfs epub epubs cbz cbr scan scans complete other misc",
  ...COLLECTIONS,
  "unsorted uncategorized uncategorised sort sorting various mixed miscellaneous inbox incoming temp tmp temporary",
  "unsortiert sortieren sonstige sonstiges verschiedene verschiedenes gemischt diverse diverses eingang posteingang",
  "divers diverses trier classer classé varios varias vario mixto clasificar ordenar varie vari misto misti ordinare",
  "ongesorteerd sorteren overig overige diversen gemengd vários várias diversos diversas misturado classificar",
  "nieposortowane posortowania różne inne mieszane разное несортированное прочее входящие",
  "osorterat sortera blandat övrigt usorteret usortert sortere blandet andet annet lajittelematon lajiteltava sekalaista muut nezařazené různé ostatní",
);
/** Words that may stand before a sorting word: "À trier", "Sin clasificar". */
export const SORTING_HELPERS = wordSet("non à sin por da te zu att å");
/**
 * What a folder with all issues of a year or a magazine is called: "Wired 2024 Full Year Pack". Alone, such a word can
 * be a magazine: "RUN", "Set".
 */
export const COLLECTION_WORDS = wordSet(
  ...COLLECTIONS,
  "full complete entire run set sets pack packs bundle year years komplett komplette kompletter komplettes vollständig paket jahr jahre",
  "complet complète intégrale intégral lot année completo completa conjunto paquete año pacchetto anno compleet volledig volledige pakket jaar",
  "pacote ano kompletny kompletna komplet pakiet zestaw rok полный полная комплект набор год år pakke koko vuosi kompletní balík",
);
/** What stands beside the year of a decade: "1920s", "1920er", "Années 1920". */
export const DECADE_WORDS = wordSet("s er ers ies années anni años anos jaren lata talet luku");
export const REGIONS = wordSet(
  "us usa uk gb eu de fr es it nl pl se dk ca au nz jp br mx int international europe australia canada germany deutschland france italia españa",
);
/** Left out when a name is compared: "The Economist" and "Economist" are one magazine. */
export const ARTICLES = wordSet("the der die das le la les el il de het");

/** File names that say nothing about the issue: `issue.pdf`, `scan_0043.pdf`. A number after one counts pages or scans. */
export const PLAIN_FILE_WORDS = wordSet(
  "issue magazine magazin scan scans img image page pages file doc document full complete cover book untitled copy ocr dsc",
);
/** Words whose number is not an issue number: "Issue 12 Part 2". */
export const PART_WORDS = wordSet("part pt parte teil partie del deel część část scan scans img image page pages seite file doc document copy dsc");
/** Left over from a release or an export, at the end of a name or in brackets. */
export const NOISE_WORDS = wordSet(
  "pdf epub cbz cbr true truepdf hq hd lq digital retail hybrid scan scans scanned rescan ocr ebook emagazine repack calibre free",
);
