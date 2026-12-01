import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import lessons from "@/lib/lessons/content.json";
import { bankKey } from "@/lib/translation-normalize";
import { WORD_BANK_BATCHES, batchKeyCount, lookupBatchKey } from "./index";

/**
 * ПЕРЕВОДЫ ПАРТИЙ НЕ ВЫДУМАНЫ — сторож долга 171 (заход 7.312).
 *
 * Правило владельца: в банк идёт только перевод, который уже есть в
 * проекте и проверен. Для партий это значит одно: у каждой строки в
 * `from` назван урок, в словаре (`vocabulary`) которого ТА ЖЕ словоформа
 * стоит отдельной строкой, и перевод партии равен переводу урока знак в
 * знак (несколько уроков — склейка через «; » в том же порядке). Любая
 * «поправка от себя» роняет этот тест.
 */
type Vocab = { word: string; translation: string };
const LESSONS = lessons as unknown as Record<string, { vocabulary?: Vocab[] }>;

function lessonTranslation(slug: string, word: string): string | null {
  const row = (LESSONS[slug]?.vocabulary ?? []).find((v) => v.word.trim().toLowerCase() === word);
  return row ? row.translation : null;
}

const all = WORD_BANK_BATCHES.flatMap((b) => b.entries);

describe("партии своего банка переводов (долг 171)", () => {

  it("каждая партия небольшая — не больше 150 слов (решение владельца 7.312)", () => {
    for (const batch of WORD_BANK_BATCHES) expect(batch.entries.length).toBeLessThanOrEqual(150);
    expect(all.length).toBeGreaterThan(0);
  });

  it("ключ — одна русская словоформа в записи bankKey, без повторов", () => {
    const seen = new Set<string>();
    for (const entry of all) {
      expect(bankKey(entry.word), entry.word).toBe(entry.word);
      expect(seen.has(entry.word), `повтор ${entry.word}`).toBe(false);
      seen.add(entry.word);
    }
    expect(batchKeyCount()).toBe(all.length);
  });

  it("перевод равен словарю названного урока знак в знак (партии «lesson-verbatim»)", () => {
    const bad: string[] = [];
    const lessonRows = WORD_BANK_BATCHES.filter((b) => (b.rule ?? "lesson-verbatim") === "lesson-verbatim").flatMap((b) => b.entries);
    expect(lessonRows.length).toBeGreaterThan(0);
    for (const entry of lessonRows) {
      if (!entry.from) {
        bad.push(`${entry.word}: у партии урока нет from`);
        continue;
      }
      expect(entry.from.length, entry.word).toBeGreaterThan(0);
      const parts = entry.from.map((slug) => lessonTranslation(slug, entry.word));
      if (parts.some((p) => p === null)) {
        bad.push(`${entry.word}: в ${entry.from.join(", ")} такой строки словаря нет`);
        continue;
      }
      const expected = parts.join("; ");
      if (entry.translation !== expected) bad.push(`${entry.word}: «${entry.translation}» ≠ урок «${expected}»`);
    }
    expect(bad).toEqual([]);
  });

  it("отклонённые слова не попали ни в свою партию, ни в более раннюю; в более позднюю — только по утверждению владельца", () => {
    WORD_BANK_BATCHES.forEach((batch, i) => {
      for (const r of batch.rejected) {
        expect(r.reason.length).toBeGreaterThan(10);
        WORD_BANK_BATCHES.forEach((other, j) => {
          const taken = other.entries.some((e) => e.word === r.word);
          if (j <= i) expect(taken, `${r.word}: отклонено в партии ${batch.batch}, но стоит в партии ${other.batch}`).toBe(false);
          // «всех»: в партии 1 отклонено (урок давал узкое «que todos»),
          // в партии 2 — перевод «todos (gen./acus.)», утверждённый владельцем.
          else if (taken) expect(other.rule, `${r.word} вернулось в партию ${other.batch} без утверждения`).toBe("owner-approved");
        });
      }
    });
  });

  it("поиск по ключу: слово партии находится, чужое — нет (позитивный и отрицательный контроль)", () => {
    expect(lookupBatchKey("ему")).toBe("a él");
    expect(lookupBatchKey("хорошо")).toBe("bien");
    expect(lookupBatchKey("показывает")).toBe("muestra");
    expect(lookupBatchKey("такова")).toBe("así es; es la siguiente");
    expect(lookupBatchKey("стоит")).toBeNull();
    expect(lookupBatchKey("за")).toBeNull();
    expect(lookupBatchKey("может")).toBeNull();
  });

  it("слова-пробы «Прода после выката» (scripts/prod-smoke.mjs) есть в своих партиях", () => {
    const smoke = readFileSync("scripts/prod-smoke.mjs", "utf-8");
    const probe = /const WORD_BANK_PROBE = "([^"]+)"/.exec(smoke)?.[1];
    expect(probe, "проба в prod-smoke.mjs не найдена").toBeTruthy();
    expect(lookupBatchKey(probe as string)).not.toBeNull();
    const probe2 = /const WORD_BANK_PROBE_2 = "([^"]+)"/.exec(smoke)?.[1];
    const token2 = /const WORD_BANK_PROBE_2_TOKEN = '([^']+)'/.exec(smoke)?.[1];
    const batch2 = WORD_BANK_BATCHES.find((b) => b.batch === 2)!;
    const row = batch2.entries.find((e) => e.word === probe2);
    expect(row, `проба партии 2 «${probe2}» не из партии 2`).toBeTruthy();
    expect(lookupBatchKey(probe2 as string)).toBe(row!.translation);
    expect(token2).toBe(`"translation":${JSON.stringify(row!.translation)},"source":"lesson"`);
    const probe3 = /const WORD_BANK_PROBE_3 = "([^"]+)"/.exec(smoke)?.[1];
    const token3 = /const WORD_BANK_PROBE_3_TOKEN = '([^']+)'/.exec(smoke)?.[1];
    const row3 = WORD_BANK_BATCHES.find((b) => b.batch === 3)!.entries.find((e) => e.word === probe3);
    expect(row3, `проба партии 3 «${probe3}» не из партии 3`).toBeTruthy();
    expect(lookupBatchKey(probe3 as string)).toBe(row3!.translation);
    expect(token3).toBe(`"translation":${JSON.stringify(row3!.translation)},"source":"lesson"`);
    const probe4 = /const WORD_BANK_PROBE_4 = "([^"]+)"/.exec(smoke)?.[1];
    const token4 = /const WORD_BANK_PROBE_4_TOKEN = '([^']+)'/.exec(smoke)?.[1];
    const row4 = WORD_BANK_BATCHES.find((b) => b.batch === 4)!.entries.find((e) => e.word === probe4);
    expect(row4, `проба партии 4 «${probe4}» не из партии 4`).toBeTruthy();
    expect(lookupBatchKey(probe4 as string)).toBe(row4!.translation);
    expect(token4).toBe(`"translation":${JSON.stringify(row4!.translation)},"source":"lesson"`);
    const words5 = JSON.parse(/const WORD_BANK_PROBE_5 = (\[[^\]]+\]);/.exec(smoke)?.[1] ?? "[]") as string[];
    const tokens5 = [...(/const WORD_BANK_PROBE_5_TOKENS = \[([\s\S]*?)\];/.exec(smoke)?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(words5.length, "пробы партии 5 в prod-smoke.mjs не найдены").toBeGreaterThanOrEqual(2);
    expect(tokens5.length).toBe(words5.length);
    const batch5 = WORD_BANK_BATCHES.find((b) => b.batch === 5)!;
    words5.forEach((w, i) => {
      const row5 = batch5.entries.find((e) => e.word === w);
      expect(row5, `проба партии 5 «${w}» не из партии 5`).toBeTruthy();
      expect(lookupBatchKey(w)).toBe(row5!.translation);
      expect(tokens5[i]).toBe(`"translation":${JSON.stringify(row5!.translation)},"source":"lesson"`);
    });
    const words6 = JSON.parse(/const WORD_BANK_PROBE_6 = (\[[^\]]+\]);/.exec(smoke)?.[1] ?? "[]") as string[];
    const tokens6 = [...(/const WORD_BANK_PROBE_6_TOKENS = \[([\s\S]*?)\];/.exec(smoke)?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(words6.length, "пробы партии 6 в prod-smoke.mjs не найдены").toBeGreaterThanOrEqual(3);
    expect(tokens6.length).toBe(words6.length);
    const batch6 = WORD_BANK_BATCHES.find((b) => b.batch === 6)!;
    expect(words6.some((w) => RETURNED_6.includes(w)), "среди проб партии 6 нет возвращённого слова").toBe(true);
    words6.forEach((w, i) => {
      const row6 = batch6.entries.find((e) => e.word === w);
      expect(row6, `проба партии 6 «${w}» не из партии 6`).toBeTruthy();
      expect(lookupBatchKey(w)).toBe(row6!.translation);
      expect(tokens6[i]).toBe(`"translation":${JSON.stringify(row6!.translation)},"source":"lesson"`);
    });
    const words7 = JSON.parse(/const WORD_BANK_PROBE_7 = (\[[^\]]+\]);/.exec(smoke)?.[1] ?? "[]") as string[];
    const tokens7 = [...(/const WORD_BANK_PROBE_7_TOKENS = \[([\s\S]*?)\];/.exec(smoke)?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(words7.length, "пробы партии 7 в prod-smoke.mjs не найдены").toBeGreaterThanOrEqual(3);
    expect(tokens7.length).toBe(words7.length);
    const batch7 = WORD_BANK_BATCHES.find((b) => b.batch === 7)!;
    words7.forEach((w, i) => {
      const row7 = batch7.entries.find((e) => e.word === w);
      expect(row7, `проба партии 7 «${w}» не из партии 7`).toBeTruthy();
      expect(lookupBatchKey(w)).toBe(row7!.translation);
      expect(tokens7[i]).toBe(`"translation":${JSON.stringify(row7!.translation)},"source":"lesson"`);
    });
    const words8 = JSON.parse(/const WORD_BANK_PROBE_8 = (\[[^\]]+\]);/.exec(smoke)?.[1] ?? "[]") as string[];
    const tokens8 = [...(/const WORD_BANK_PROBE_8_TOKENS = \[([\s\S]*?)\];/.exec(smoke)?.[1] ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(words8.length, "пробы партии 8 в prod-smoke.mjs не найдены").toBeGreaterThanOrEqual(3);
    expect(tokens8.length).toBe(words8.length);
    const batch8 = WORD_BANK_BATCHES.find((b) => b.batch === 8)!;
    words8.forEach((w, i) => {
      const row8 = batch8.entries.find((e) => e.word === w);
      expect(row8, `проба партии 8 «${w}» не из партии 8`).toBeTruthy();
      expect(lookupBatchKey(w)).toBe(row8!.translation);
      expect(tokens8[i]).toBe(`"translation":${JSON.stringify(row8!.translation)},"source":"lesson"`);
    });
  });
});

/**
 * ПАРТИЯ 2 = УТВЕРЖДЁННЫЙ ВЛАДЕЛЬЦЕМ СПИСОК — сторож долга 171 (заход 7.314).
 *
 * Список составил заход 7.313 (`docs/word-bank-batch-02-proposal.md`, таблица
 * «Итог» — 64 строки, «Отложено» — 32), владелец 26.11.2026 утвердил его
 * целиком с двумя поправками. Тест читает таблицу документа, накладывает
 * поправки (ниже, дословно из решения владельца) и требует, чтобы файл
 * партии совпал с этим знак в знак: те же слова в том же порядке, те же
 * переводы, у каждого — источник с отметкой утверждения. Подмена любого
 * перевода, лишнее или пропавшее слово, «тихое» слово из «Отложено» —
 * красный `npm run test`.
 */
const OWNER_CORRECTIONS: Record<number, string> = {
  45: "así es; es la siguiente", // «такова»: «Такова жизнь» — así es, «Мораль такова» — es la siguiente
  54: "compañía, empresa", // «компании»: и фирма, и компания людей
};

function proposalTables(path = "docs/word-bank-batch-02-proposal.md"): { accepted: { n: number; word: string; translation: string; source: string; uses: number }[]; deferred: string[] } {
  const doc = readFileSync(path, "utf-8");
  const accepted: { n: number; word: string; translation: string; source: string; uses: number }[] = [];
  const deferred: string[] = [];
  let section: "acc" | "def" | null = null;
  for (const line of doc.split("\n")) {
    if (line.startsWith("## ")) section = line.startsWith("## Итог") ? "acc" : line.startsWith("## Отложено") ? "def" : null;
    if (!line.startsWith("| ") || line.startsWith("|---")) continue;
    const cells = line.trim().replace(/^\|\s*|\s*\|$/g, "").split(" | ").map((c) => c.trim());
    if (section === "acc" && /^\d+$/.test(cells[0])) {
      accepted.push({ n: Number(cells[0]), word: cells[1], translation: cells[2], source: cells[3], uses: Number(cells[4]) });
    } else if (section === "def" && cells[0] !== "слово") {
      deferred.push(cells[0]);
    }
  }
  return { accepted, deferred };
}

describe("партия 2 своего банка = список, утверждённый владельцем 26.11.2026 (долг 171)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 2)!;
  const { accepted, deferred } = proposalTables();

  it("документ разобран целиком: 64 принятых, 32 отложенных (пустой разбор — красный)", () => {
    expect(accepted.length).toBe(64);
    expect(deferred.length).toBe(32);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-02-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-26");
    expect(batch.approval?.corrections).toEqual(Object.fromEntries(Object.entries(OWNER_CORRECTIONS)));
  });

  it("каждое слово, перевод и порядок — как в утверждённом списке с поправками владельца", () => {
    const expected = accepted.map((r) => ({ n: r.n, word: r.word, translation: OWNER_CORRECTIONS[r.n] ?? r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
  });

  it("у каждого слова назван источник и отметка утверждения владельца", () => {
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!/владельц[а-я]* 26\.11\.2026/.test(src)) bad.push(`${entry.word}: нет отметки владельца`);
      if (OWNER_CORRECTIONS[entry.n!] !== undefined) {
        if (!src.includes("поправка владельца")) bad.push(`${entry.word}: поправка владельца не названа`);
      } else if (row.source === "перевод предложен агентом") {
        if (!src.startsWith("перевод предложен агентом")) bad.push(`${entry.word}: источник «агент» потерян`);
      } else {
        // Урок/карточка из списка — дословно, «форма — агент» — с отметкой.
        const base = row.source.replace("форма — агент", "форма предложена агентом");
        if (!src.startsWith(base)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
      }
      // Названный урок существует.
      for (const slug of src.match(/урок ([abc][12]-\d+)/g) ?? []) {
        if (!LESSONS[slug.slice(5)]) bad.push(`${entry.word}: урока ${slug} нет в content.json`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("32 отложенных многозначных слова не попали ни в одну партию", () => {
    const keys = new Set(all.map((e) => e.word));
    expect(deferred.filter((w) => keys.has(w))).toEqual([]);
    expect(deferred.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...deferred].sort());
  });
});

/**
 * ПАРТИЯ 3 = УТВЕРЖДЁННЫЙ ВЛАДЕЛЬЦЕМ СПИСОК — сторож долга 171 (заход 7.316).
 *
 * Список составил заход 7.315 (`docs/word-bank-batch-03-proposal.md`, таблица
 * «Итог» — 150 строк, «Отложено» — 21). Владелец 27.11.2026 утвердил его с
 * решениями по 15 спорным словам: десять поправок перевода (ниже, дословно из
 * решения, по номеру строки «Итога»); «берёт», «знает», «любит», «ради»,
 * «рыбка», «оказывается» — как предложено; «навстречу» — не записывать, к
 * отложенным (в «Итог» оно и не входило, поэтому записаны все 150 строк).
 * Тест читает таблицы документа, накладывает поправки и требует совпадения
 * файла партии знак в знак — как у партии 2.
 */
const OWNER_CORRECTIONS_3: Record<number, string> = {
  20: "patio", // дворе
  62: "más fuerte; más", // сильнее
  63: "anciana, vieja", // старуха — anciana первой
  69: "se sienta; se sube", // садится
  70: "sabía, conocía", // знал — оба глагола
  102: "sabía, conocía", // знала — оба глагола
  108: "final", // конце
  116: "niños, hijos", // детей — оба
  122: "fuerte; profundamente", // крепко
  144: "lado, parte", // стороны
};
/** Решение владельца 27.11.2026: не записывать, перенести к отложенным. */
const OWNER_DEFERRED_3 = ["навстречу"];

describe("партия 3 своего банка = список, утверждённый владельцем 27.11.2026 (долг 171)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 3)!;
  const { accepted, deferred } = proposalTables("docs/word-bank-batch-03-proposal.md");

  it("документ разобран целиком: 150 принятых, 21 отложенное (пустой разбор — красный)", () => {
    expect(batch, "партии 3 нет в WORD_BANK_BATCHES").toBeTruthy();
    expect(accepted.length).toBe(150);
    expect(deferred.length).toBe(21);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-03-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-27");
    expect(batch.approval?.corrections).toEqual(Object.fromEntries(Object.entries(OWNER_CORRECTIONS_3)));
  });

  it("каждое слово, перевод и порядок — как в утверждённом списке с поправками владельца", () => {
    const expected = accepted
      .filter((r) => !OWNER_DEFERRED_3.includes(r.word))
      .map((r) => ({ n: r.n, word: r.word, translation: OWNER_CORRECTIONS_3[r.n] ?? r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
  });

  it("у каждого слова назван источник и отметка утверждения владельца", () => {
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!/владельц[а-я]* 27\.11\.2026/.test(src)) bad.push(`${entry.word}: нет отметки владельца`);
      if (OWNER_CORRECTIONS_3[entry.n!] !== undefined && !src.includes("поправка владельца")) bad.push(`${entry.word}: поправка владельца не названа`);
      if (row.source === "перевод предложен агентом") {
        if (!src.startsWith("перевод предложен агентом") && !src.startsWith("перевод — поправка владельца")) bad.push(`${entry.word}: источник «агент» потерян`);
      } else {
        const base = row.source.replace("форма — агент", "форма предложена агентом");
        if (!src.startsWith(base)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
      }
      for (const slug of src.match(/урок ([abc][12]-\d+)/g) ?? []) {
        if (!LESSONS[slug.slice(5)]) bad.push(`${entry.word}: урока ${slug} нет в content.json`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("21 отложенное слово списка и «навстречу» не попали ни в одну партию", () => {
    const keys = new Set(all.map((e) => e.word));
    const off = [...deferred, ...OWNER_DEFERRED_3];
    expect(off.filter((w) => keys.has(w))).toEqual([]);
    expect(off.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...off].sort());
  });

  it("«coger» нет ни в одном переводе партий (в Мексике — грубое слово)", () => {
    expect(all.filter((e) => /\bcoger\b|\bcog[eií]/i.test(e.translation)).map((e) => e.word)).toEqual([]);
  });
});

/**
 * ПАРТИЯ 4 = ФОРМЫ «БРАТЬ / ВЗЯТЬ» ПО ЗАДАНИЮ ВЛАДЕЛЬЦА 7.323 — сторож долга 171.
 *
 * Владелец в задании 7.323 (29.11.2026) сам назвал слова и правило перевода:
 * «формы «брать / взять» с переводом через tomar / agarrar, без coger». Список —
 * `docs/word-bank-batch-04-proposal.md` (таблицы «Итог» — 26 строк, «Отложено» —
 * 5 возвратных многозначных форм). Тест читает таблицы и требует совпадения файла
 * знак в знак — как у партий 2 и 3, — и сверх того: каждая строка — форма брать/взять,
 * каждый перевод — tomar И agarrar.
 */
describe("партия 4 своего банка = формы «брать / взять» через tomar / agarrar (задание владельца 7.323)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 4)!;
  const { accepted, deferred } = proposalTables("docs/word-bank-batch-04-proposal.md");

  it("документ разобран целиком: 26 принятых, 5 отложенных (пустой разбор — красный)", () => {
    expect(batch, "партии 4 нет в WORD_BANK_BATCHES").toBeTruthy();
    expect(accepted.length).toBe(26);
    expect(deferred.length).toBe(5);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-04-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-29");
    expect(batch.approval?.corrections).toEqual({});
  });

  it("каждое слово, перевод и порядок — как в списке", () => {
    const expected = accepted.map((r) => ({ n: r.n, word: r.word, translation: r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
  });

  it("только формы брать/взять, перевод — tomar и agarrar, у каждой строки — карточка-источник и отметка задания", () => {
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!/^(бер|бра|взя|возьм)/.test(entry.word)) bad.push(`${entry.word}: не форма брать/взять`);
      if (!/\btom/.test(entry.translation) || !/\bagarr/.test(entry.translation)) {
        // Причастие и деепричастие — одно слово: «tomada», «que tomó», «tomando, tras tomar».
        if (!["взятая", "взявшая", "взяв"].includes(entry.word)) bad.push(`${entry.word}: «${entry.translation}» — не tomar + agarrar`);
        else if (!/\btom/.test(entry.translation)) bad.push(`${entry.word}: «${entry.translation}» — не tomar`);
      }
      if (!src.includes("по заданию владельца 7.323 (29.11.2026)")) bad.push(`${entry.word}: нет отметки задания владельца`);
      const base = row.source.replace("форма — агент", "форма предложена агентом");
      if (!src.startsWith(base)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
    }
    expect(bad).toEqual([]);
  });

  it("«берёт» и «взял» остаются в партии 3; начальные формы — у карточек, не в партиях", () => {
    expect(batch.entries.some((e) => e.word === "берёт" || e.word === "взял")).toBe(false);
    expect(lookupBatchKey("берёт")).toBe("toma, agarra");
    expect(lookupBatchKey("брать")).toBeNull();
    expect(lookupBatchKey("взять")).toBeNull();
  });

  it("5 отложенных возвратных форм не попали ни в одну партию", () => {
    const keys = new Set(all.map((e) => e.word));
    expect(deferred.filter((w) => keys.has(w))).toEqual([]);
    expect(deferred.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...deferred].sort());
  });
});

/**
 * ПАРТИЯ 5 = СПИСОК 7.323, УТВЕРЖДЁННЫЙ ВЛАДЕЛЬЦЕМ 29.11.2026 КРОМЕ 12 СПОРНЫХ — сторож долга 171 (заход 7.324).
 *
 * Список — `docs/word-bank-batch-05-proposal.md` (таблицы «Итог» — 150 строк, «Отложено» — 44). Решение владельца
 * (задание 7.324): «утверждаю» для всех слов, КРОМЕ 12 спорных в начале файла (это 14 словоформ «Итога») — их в
 * отложенные. Вторая, независимая проверка захода 7.324 сняла ещё 13 слов (двусмысленное в Мексике, перевод не той
 * формы, что в рассказах) — тоже в отложенные, раздел «Решение владельца» документа. Поправок перевода нет: файл
 * обязан совпасть с таблицей знак в знак за вычетом этих двух списков.
 */
const OWNER_DEFERRED_5 = ["работает", "играет", "играл", "сезона", "пирог", "мужик", "мастер", "мастера", "снимок", "поле", "раза", "должен", "получается", "расстроилась"];
/** 4 из 13 снятых перепроверкой 7.324 возвращены в партию 6 с исправленным переводом (задание владельца 7.325). */
const RETURNED_6 = ["собаку", "варежку", "небольшой", "фотографии"];
const RECHECK_DEFERRED_5 = ["собаку", "варежку", "небольшой", "двора", "против", "старой", "каждой", "которой", "которых", "трёх", "фотографии", "квартире", "глаза"];

describe("партия 5 своего банка = список 7.323, утверждённый владельцем 29.11.2026 кроме 12 спорных (долг 171)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 5)!;
  const { accepted, deferred } = proposalTables("docs/word-bank-batch-05-proposal.md");
  const off = [...OWNER_DEFERRED_5, ...RECHECK_DEFERRED_5];

  it("документ разобран целиком: 150 принятых, 44 отложенных; 14 + 13 сняты, записано 123", () => {
    expect(batch, "партии 5 нет в WORD_BANK_BATCHES").toBeTruthy();
    expect(accepted.length).toBe(150);
    expect(deferred.length).toBe(44);
    expect(off.every((w) => accepted.some((r) => r.word === w)), "снятое слово не из «Итога»").toBe(true);
    expect(new Set(off).size).toBe(27);
    expect(batch.entries.length).toBe(123);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-05-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-29");
    expect(batch.approval?.corrections).toEqual({});
  });

  it("каждое слово, перевод и порядок — как в утверждённом списке (без поправок)", () => {
    const expected = accepted
      .filter((r) => !off.includes(r.word))
      .map((r) => ({ n: r.n, word: r.word, translation: r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
  });

  it("у каждого слова назван источник и отметка утверждения владельца", () => {
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!/владельц[а-я]* 29\.11\.2026/.test(src)) bad.push(`${entry.word}: нет отметки владельца`);
      const base = row.source.replace("форма — агент", "форма предложена агентом");
      if (!src.startsWith(base)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
    }
    expect(bad).toEqual([]);
  });

  it("44 отложенных списка, 12 спорных и 13 снятых перепроверкой не попали ни в одну партию (кроме 4, возвращённых в партию 6)", () => {
    const all5 = [...deferred, ...off];
    const stillOff = all5.filter((w) => !RETURNED_6.includes(w));
    const keys = new Set(all.map((e) => e.word));
    expect(stillOff.filter((w) => keys.has(w))).toEqual([]);
    expect(stillOff.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...all5].sort());
    // возвращённые (задание 7.325) — только из снятых перепроверкой и только в партии 6
    expect(RETURNED_6.every((w) => RECHECK_DEFERRED_5.includes(w))).toBe(true);
    for (const w of RETURNED_6) {
      const holders = WORD_BANK_BATCHES.filter((b) => b.entries.some((e) => e.word === w)).map((b) => b.batch);
      expect(holders, w).toEqual([6]);
    }
  });

  it("решение владельца и снятые перепроверкой записаны в документе списка", () => {
    const doc = readFileSync("docs/word-bank-batch-05-proposal.md", "utf-8");
    const decision = doc.slice(doc.indexOf("## Решение владельца"));
    expect(doc.includes("## Решение владельца")).toBe(true);
    for (const w of off) expect(decision.includes(`«${w}»`), `${w} не названо в решении`).toBe(true);
  });
});

/**
 * ПАРТИЯ 6 — по схеме партии 5, утверждена владельцем заранее (задание 7.325, 30.11.2026): в банк — всё, что прошло
 * вторую, независимую проверку, сомнительное — в отложенные. Список — `docs/word-bank-batch-06-proposal.md`
 * (таблицы «Итог» — 150 строк, «Отложено» — 33). Файл обязан совпасть с «Итогом» знак в знак; ни одно отложенное
 * слово не попадает ни в одну партию; «coger», «perra», «manopla» — нигде.
 */
describe("партия 6 своего банка = список 7.325, утверждённый владельцем заранее (долг 171)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 6)!;
  const { accepted, deferred } = proposalTables("docs/word-bank-batch-06-proposal.md");

  it("документ разобран целиком: 150 принятых, 33 отложенных (пустой разбор — красный)", () => {
    expect(batch, "партии 6 нет в WORD_BANK_BATCHES").toBeTruthy();
    expect(accepted.length).toBe(150);
    expect(deferred.length).toBe(33);
    expect(batch.entries.length).toBe(150);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-06-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-30");
    expect(batch.approval?.corrections).toEqual({});
  });

  it("каждое слово, перевод, порядок и источник — как в списке, у каждого отметка второй проверки и владельца", () => {
    const expected = accepted.map((r) => ({ n: r.n, word: r.word, translation: r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!src.startsWith(row.source)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
      if (!/вторую проверку, утверждён владельцем заранее 30\.11\.2026/.test(src)) bad.push(`${entry.word}: нет отметки`);
    }
    expect(bad).toEqual([]);
  });

  it("33 отложенных слова партии 6 не попали ни в одну партию; в rejected — ровно они", () => {
    const keys = new Set(all.map((e) => e.word));
    expect(deferred.filter((w) => keys.has(w))).toEqual([]);
    expect(deferred.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...deferred].sort());
  });

  it("4 возвращённых слова — в партии 6 с исправленным переводом, без perra / manopla", () => {
    const row = (w: string) => batch.entries.find((e) => e.word === w)?.translation;
    expect(row("собаку")).toBe("perro (acus.)");
    expect(row("небольшой")).toBe("pequeño, pequeña");
    expect(RETURNED_6.every((w) => /возвращено из отложенных партии 5/.test(batch.entries.find((e) => e.word === w)?.source ?? ""))).toBe(true);
    expect(batch.entries.filter((e) => /\bperra|manopla/i.test(e.translation)).map((e) => e.word)).toEqual([]);
  });

  it("«coger» нет ни в одной строке партии 6", () => {
    expect(batch.entries.filter((e) => /\bcog|\bcoj[aeoií]/i.test(e.translation)).map((e) => e.word)).toEqual([]);
  });

  it("решение владельца записано в документе списка", () => {
    const doc = readFileSync("docs/word-bank-batch-06-proposal.md", "utf-8");
    expect(doc.includes("## Решение владельца")).toBe(true);
    const decision = doc.slice(doc.indexOf("## Решение владельца"));
    for (const w of RETURNED_6) expect(decision.includes(`«${w}»`), `${w} не названо`).toBe(true);
  });
});

/**
 * ПАРТИЯ 7 — по правилам партий 3–6, утверждена владельцем заранее (задание 7.328, 30.11.2026): вторую проверку делает
 * агент, всё прошедшее её — в банк, сомнительное (в т. ч. странное или грубое в Мексике) — в отложенные с причиной.
 * Список — `docs/word-bank-batch-07-proposal.md` (таблицы «Итог» — 150 строк, «Отложено» — 29). Файл обязан совпасть
 * с «Итогом» знак в знак; 11 кандидатов из записи 7.325 — в партии; отложенные — ни в одной партии; «coger», «perra»,
 * «manopla», «zorra» — нигде.
 */
const CANDIDATES_7 = ["начинается", "осталось", "настаивал", "утра", "осталась", "минуты", "почувствовал", "обычного", "кофейню", "доброта", "переехал"];

describe("партия 7 своего банка = список 7.328, утверждённый владельцем заранее (долг 171)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 7)!;
  const { accepted, deferred } = proposalTables("docs/word-bank-batch-07-proposal.md");

  it("документ разобран целиком: 150 принятых, 29 отложенных (пустой разбор — красный)", () => {
    expect(batch, "партии 7 нет в WORD_BANK_BATCHES").toBeTruthy();
    expect(accepted.length).toBe(150);
    expect(deferred.length).toBe(29);
    expect(batch.entries.length).toBe(150);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-07-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-30");
    expect(batch.approval?.corrections).toEqual({});
  });

  it("каждое слово, перевод, порядок и источник — как в списке, у каждого отметка второй проверки и владельца", () => {
    const expected = accepted.map((r) => ({ n: r.n, word: r.word, translation: r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!src.startsWith(row.source)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
      if (!/вторую проверку, утверждён владельцем заранее 30\.11\.2026/.test(src)) bad.push(`${entry.word}: нет отметки`);
    }
    expect(bad).toEqual([]);
  });

  it("11 кандидатов из записи 7.325 — в партии 7 с отметкой", () => {
    for (const w of CANDIDATES_7) {
      const e = batch.entries.find((x) => x.word === w);
      expect(e, `${w} нет в партии 7`).toBeTruthy();
      expect(e!.source).toMatch(/кандидат партии 7 из записи 7\.325/);
    }
  });

  it("29 отложенных слов партии 7 не попали ни в одну партию; в rejected — ровно они, у каждого причина", () => {
    const keys = new Set(all.map((e) => e.word));
    expect(deferred.filter((w) => keys.has(w))).toEqual([]);
    expect(deferred.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...deferred].sort());
    expect(batch.rejected.filter((r) => r.reason.trim().length < 10).map((r) => r.word)).toEqual([]);
  });

  it("ни «coger», ни «perra», «manopla», «zorra» нет ни в одной строке партии 7", () => {
    expect(batch.entries.filter((e) => /\bcog|\bcoj[aeoií]|\bperra|manopla|\bzorra/i.test(e.translation)).map((e) => e.word)).toEqual([]);
  });

  it("решение владельца записано в документе списка", () => {
    const doc = readFileSync("docs/word-bank-batch-07-proposal.md", "utf-8");
    expect(doc.includes("## Решение владельца")).toBe(true);
  });
});

/**
 * ПАРТИЯ 8 — по правилам партии 7, утверждена владельцем заранее (задание 7.329, 30.11.2026): вторую проверку делает
 * агент, всё прошедшее её — в банк, сомнительное (в т. ч. странное или грубое в Мексике) — в отложенные с причиной.
 * Список — `docs/word-bank-batch-08-proposal.md` (таблицы «Итог» — 150 строк, «Отложено» — 35). Файл обязан совпасть
 * с «Итогом» знак в знак; 11 кандидатов из записи 7.328 — в партии; отложенные — ни в одной партии; «coger», «perra»,
 * «manopla», «zorra», «huevo» — нигде; испанские «bocadillo», «tarta», «chaqueta» (так в Испании) — нигде.
 */
const CANDIDATES_8 = ["страны", "пытался", "стоя", "берегу", "страницу", "итоге", "стране", "поговорить", "передать", "репутацию", "следующее"];

describe("партия 8 своего банка = список 7.329, утверждённый владельцем заранее (долг 171)", () => {
  const batch = WORD_BANK_BATCHES.find((b) => b.batch === 8)!;
  const { accepted, deferred } = proposalTables("docs/word-bank-batch-08-proposal.md");

  it("документ разобран целиком: 150 принятых, 35 отложенных (пустой разбор — красный)", () => {
    expect(batch, "партии 8 нет в WORD_BANK_BATCHES").toBeTruthy();
    expect(accepted.length).toBe(150);
    expect(deferred.length).toBe(35);
    expect(batch.entries.length).toBe(150);
    expect(batch.rule).toBe("owner-approved");
    expect(batch.approval?.list).toBe("docs/word-bank-batch-08-proposal.md");
    expect(batch.approval?.date).toBe("2026-11-30");
    expect(batch.approval?.corrections).toEqual({});
  });

  it("каждое слово, перевод, порядок и источник — как в списке, у каждого отметка второй проверки и владельца", () => {
    const expected = accepted.map((r) => ({ n: r.n, word: r.word, translation: r.translation, storyUses: r.uses }));
    const actual = batch.entries.map((e) => ({ n: e.n, word: e.word, translation: e.translation, storyUses: e.storyUses }));
    expect(actual).toEqual(expected);
    const bad: string[] = [];
    for (const entry of batch.entries) {
      const row = accepted.find((r) => r.n === entry.n)!;
      const src = entry.source ?? "";
      if (!src.startsWith(row.source)) bad.push(`${entry.word}: источник «${src}» ≠ списку «${row.source}»`);
      if (!/вторую проверку, утверждён владельцем заранее 30\.11\.2026/.test(src)) bad.push(`${entry.word}: нет отметки`);
    }
    expect(bad).toEqual([]);
  });

  it("11 кандидатов из записи 7.328 — в партии 8 с отметкой", () => {
    for (const w of CANDIDATES_8) {
      const e = batch.entries.find((x) => x.word === w);
      expect(e, `${w} нет в партии 8`).toBeTruthy();
      expect(e!.source).toMatch(/кандидат партии 8 из записи 7\.328/);
    }
  });

  it("35 отложенных слов партии 8 не попали ни в одну партию; в rejected — ровно они, у каждого причина", () => {
    const keys = new Set(all.map((e) => e.word));
    expect(deferred.filter((w) => keys.has(w))).toEqual([]);
    expect(deferred.every((w) => lookupBatchKey(w) === null)).toBe(true);
    expect(batch.rejected.map((r) => r.word).sort()).toEqual([...deferred].sort());
    expect(batch.rejected.filter((r) => r.reason.trim().length < 10).map((r) => r.word)).toEqual([]);
  });

  it("ни грубых в Мексике, ни испанских-только слов нет ни в одной строке партии 8", () => {
    const bad = /\bcog|\bcoj[aeoií]|\bperra|manopla|\bzorra|\bhuev|bocadillo|\btarta\b|chaqueta/i;
    expect(batch.entries.filter((e) => bad.test(e.translation)).map((e) => e.word)).toEqual([]);
  });

  it("решение владельца записано в документе списка", () => {
    const doc = readFileSync("docs/word-bank-batch-08-proposal.md", "utf-8");
    expect(doc.includes("## Решение владельца")).toBe(true);
  });
});
