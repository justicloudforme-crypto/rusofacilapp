/**
 * «MANOPLA» → «MITÓN / MITONES» В ОТВЕТАХ ВНЕШНЕГО ПЕРЕВОДЧИКА (заход 7.327;
 * решение владельца 30.11.2026 «manopla не использовать, только
 * mitón / mitones», правило 3.16).
 *
 * ПОЧЕМУ. В Мексике «manopla» — бейсбольная перчатка или кастет. Своё
 * содержимое вычищено (карточка 7.326, игры, рассказ, идиома, субтитр —
 * 7.327), но тап по слову, которого нет в карточках, уроках и своём банке,
 * берёт перевод у MyMemory, а тот на «варежка / варежкой / варежек /
 * варежках / рукавицы» отдаёт «manopla(s)» (замер живого сайта 30.11.2026).
 *
 * ГДЕ СТОИТ. Там же, где фильтр «coger» (7.320), и по той же причине — в
 * двух местах: `/api/dictionary/translate` (свежий ответ MyMemory) и
 * карточка слова в `StoryText` на показе (ответ сети и память вкладки —
 * копии, легшие в кеши до этого захода). Сторож — `npm run check:no-manopla`.
 *
 * ЧТО МЕНЯЕТ. Только целое слово: «manopla» → «mitón», «manoplas» →
 * «mitones»; mitón — мужской род, поэтому артикль прямо перед словом
 * меняется вместе с ним (la → el, una → un, las → los, unas → unos).
 * Регистр — как у исходного слова. Для русского «кастет…» (там «manopla»
 * значит именно кастет) — «puño americano / puños americanos».
 */

const ARTICLE: Record<string, string> = { la: "el", una: "un", las: "los", unas: "unos" };

function sameCase(source: string, target: string): string {
  if (source === source.toUpperCase() && source !== source.toLowerCase()) return target.toUpperCase();
  if (source[0] === source[0].toUpperCase() && source[0] !== source[0].toLowerCase()) return target[0].toUpperCase() + target.slice(1);
  return target;
}

// Без lookbehind (сторож `check:no-lookbehind`): граница слова слева —
// захваченный префикс «начало строки или не буква».
const MANOPLA_WORD = /(^|[^\p{L}])(?:(la|una|las|unas)(\s+))?(manoplas?)(?![\p{L}])/giu;

export function replaceManopla(text: string, opts: { russian?: string } = {}): string {
  if (!text || !/manopl/i.test(text)) return text;
  const knuckles = typeof opts.russian === "string" && /^кастет/i.test(opts.russian.trim());
  return text.replace(
    MANOPLA_WORD,
    (_all, lead: string, article: string | undefined, space: string | undefined, noun: string) => {
      const plural = noun.length === "manoplas".length;
      const to = knuckles ? (plural ? "puños americanos" : "puño americano") : plural ? "mitones" : "mitón";
      const word = sameCase(noun, to);
      // И mitón, и puño — мужского рода: артикль меняется в обоих случаях.
      const art = article ? `${sameCase(article, ARTICLE[article.toLowerCase()])}${space}` : "";
      return `${lead}${art}${word}`;
    },
  );
}
