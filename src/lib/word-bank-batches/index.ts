import { bankKey } from "../translation-normalize";
import batch01 from "./batch-01.json";
import batch02 from "./batch-02.json";
import batch03 from "./batch-03.json";
import batch04 from "./batch-04.json";
import batch05 from "./batch-05.json";
import batch06 from "./batch-06.json";
import batch07 from "./batch-07.json";
import batch08 from "./batch-08.json";

/**
 * ПАРТИИ СВОЕГО БАНКА ПЕРЕВОДОВ, которые живут в коде, а не в базе
 * (долг 171, заход 7.312, решение владельца 15.11.2026: «пополнять свой
 * банк небольшими партиями»).
 *
 * ПОЧЕМУ ФАЙЛ, А НЕ СТРОКИ В БАЗЕ. Отдельной таблицы у банка нет: он
 * собирается из карточек, глоссария и идиом (`word-bank.ts`), и каждая
 * из этих таблиц ВИДНА ученику целиком. Строка «ему → a él» в
 * `FlashcardCard` стала бы карточкой в колоде — без клипа озвучки (а
 * «клип у всех» — правило прода), без примера и без эмодзи. Новая
 * таблица — смена схемы, на которую разрешения нет. Файл же:
 *   · проверяется в PR глазами и тестом построчно (`index.test.ts`);
 *   · откатывается одним revert, без резервной копии и скрипта отката;
 *   · отвечает БЕЗ чтения базы — и продолжает отвечать, когда база лежит;
 *   · ничего не стирает и не перезаписывает в боевых данных.
 *
 * ОТКУДА ПЕРЕВОДЫ — по правилу партии (`rule`):
 *   · «lesson-verbatim» (партия 1, 7.312) — только из словарей уроков
 *     (`src/lib/lessons/content.json` → `vocabulary`), где та же словоформа
 *     стоит отдельной строкой; урок записан у каждого слова в `from`. Тест
 *     сличает перевод с уроком знак в знак.
 *   · «owner-approved» (партия 2, 7.314) — список, который владелец
 *     утвердил построчно (`approval.list`, с его поправками
 *     `approval.corrections`); у каждого слова в `source` — урок/карточка
 *     или «предложен агентом, утверждён владельцем». Тест сличает перевод с
 *     утверждённым списком знак в знак. Партия 3 (7.316) — то же правило:
 *     список 7.315, утверждённый владельцем 27.11.2026 с десятью поправками.
 *     Партия 4 (7.323) — формы «брать / взять»: слова и правило перевода
 *     («через tomar / agarrar, без coger») владелец назвал сам в задании 7.323.
 *     Партия 5 (7.324) — список 7.323, утверждён владельцем 29.11.2026 кроме 12
 *     спорных слов; ещё 13 слов сняты второй проверкой захода — всё это в `rejected`.
 *     Партия 6 (7.325) — по схеме партии 5: владелец 30.11.2026 заранее утвердил всё, что прошло
 *     вторую, независимую проверку; сомнительное — в `rejected`. В ней же 4 слова, снятые в 7.324,
 *     возвращены с исправленным переводом (собаку, варежку, небольшой, фотографии).
 *     Партия 7 (7.328) — по тем же правилам: вторую проверку делает агент, прошедшее её утверждено владельцем
 *     заранее; сомнительное (в т. ч. странное или грубое в Мексике) — в `rejected` с причиной.
 *     Партия 8 (7.329) — по правилам партии 7 (решение владельца в задании 7.329): 11 кандидатов из записи 7.328
 *     и следующие по частоте; сомнительное — в `rejected` с причиной.
 * Выдуманный или «поправленный» перевод в обоих случаях роняет `npm run test`.
 *
 * ФОРМЫ СЛОВА. Банк сличает словоформу как она напечатана (правило
 * `bankKey`: регистр, ударение, невидимые знаки — и ничего больше). Каждая
 * форма — своя строка: «был», «была», «было», «были» — четыре ключа, и
 * каждый со своим переводом из урока. Морфологии здесь нет намеренно —
 * почему, сказано в `translation-normalize.ts`.
 *
 * ПОРЯДОК. Партии спрашиваются ПОСЛЕ таблиц базы: если слово позже
 * появится карточкой, ответит карточка.
 */
export interface BatchEntry {
  word: string;
  translation: string;
  /** «lesson-verbatim»: уроки, из словаря которых взят перевод. */
  from?: string[];
  /** «owner-approved»: номер строки утверждённого списка и источник перевода. */
  n?: number;
  source?: string;
  storyUses: number;
}

export interface Batch {
  batch: number;
  run: string;
  /** Нет поля — партия 1, правило «lesson-verbatim». */
  rule?: "lesson-verbatim" | "owner-approved";
  approval?: { by: string; date: string; list: string; corrections: Record<string, string> };
  entries: BatchEntry[];
  rejected: { word: string; count: number; reason: string }[];
}

export const WORD_BANK_BATCHES: readonly Batch[] = [batch01 as Batch, batch02 as Batch, batch03 as Batch, batch04 as Batch, batch05 as Batch, batch06 as Batch, batch07 as Batch, batch08 as Batch];

/** Ключ → перевод по всем партиям. Первая партия, назвавшая ключ, выигрывает. */
const BATCH_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const batch of WORD_BANK_BATCHES) {
    for (const entry of batch.entries) {
      const key = bankKey(entry.word);
      const text = entry.translation.trim();
      if (key && text && !map.has(key)) map.set(key, text);
    }
  }
  return map;
})();

/** Перевод из партий для уже нормализованного ключа; `null` — слова нет. */
export function lookupBatchKey(key: string): string | null {
  return BATCH_MAP.get(key) ?? null;
}

/** Сколько ключей отвечают партиями (для замеров и тестов). */
export function batchKeyCount(): number {
  return BATCH_MAP.size;
}
