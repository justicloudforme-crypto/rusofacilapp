/**
 * Заход 7.327 (решения владельца 30.11.2026): «manopla» → «mitón / mitones»
 * во всём учебном содержимом; карточка «митенки» → «guantes sin dedos».
 * Боевую базу правит `prisma/run-7327/fix-manopla.mjs`; здесь — его
 * предохранители, файловые копии и фильтр ответов внешнего переводчика.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLUES,
  IDIOM,
  MITENKI,
  STORY_DESCRIPTION,
  STORY_TEXT_EDITS,
  decideExact,
  editPuzzleWords,
  editStoryText,
} from "../../prisma/run-7327/fix-manopla.mjs";
import { replaceManopla } from "./no-manopla-filter";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf-8");

type Card = { russian: string; translationEs: string; exampleEs: string };

describe("фильтр внешнего переводчика: manopla → mitón (7.327)", () => {
  it("формы из замера живого сайта 30.11.2026", () => {
    expect(replaceManopla("manopla", { russian: "варежка" })).toBe("mitón");
    expect(replaceManopla("manoplas", { russian: "варежек" })).toBe("mitones");
    expect(replaceManopla("Manoplas", { russian: "рукавицы" })).toBe("Mitones");
  });

  it("артикль меняет род вместе со словом, регистр сохраняется", () => {
    expect(replaceManopla("la manopla")).toBe("el mitón");
    expect(replaceManopla("Una manopla infantil")).toBe("Un mitón infantil");
    expect(replaceManopla("unas manoplas")).toBe("unos mitones");
    expect(replaceManopla("LAS MANOPLAS")).toBe("LOS MITONES");
    expect(replaceManopla("guante, manopla")).toBe("guante, mitón");
  });

  it("«кастет» — puño americano, не mitón", () => {
    expect(replaceManopla("manopla", { russian: "кастет" })).toBe("puño americano");
    expect(replaceManopla("la manopla", { russian: "кастетом" })).toBe("el puño americano");
  });

  it("чужие слова не трогаются", () => {
    for (const t of ["mitón", "guantes sin dedos", "la mano", "manotazo", ""]) expect(replaceManopla(t)).toBe(t);
  });
});

describe("скрипт базы fix-manopla (7.327)", () => {
  it("рассказ: все 10 замен ложатся по одному разу, manopla 0, род согласован", () => {
    const before = (STORY_TEXT_EDITS as string[][]).map((pair) => pair[0]).join("\n");
    const after = editStoryText(before);
    expect(after).not.toMatch(/manopl/i);
    expect(after).toContain("pudiera verlo quien");
    expect(after).toContain("el mitón infantil solitario");
    expect(after).toContain("si era suyo.");
    expect(after).toContain("sin uno—,");
    expect(() => editStoryText("ничего похожего")).toThrow(/ОТКАЗ/);
    expect(() => editStoryText(`${before}\n${STORY_TEXT_EDITS[0][0]}`)).toThrow(/ОТКАЗ/);
  });

  it("точное поле: было → стало, повтор — null, чужое значение — отказ", () => {
    expect(decideExact(IDIOM.before, IDIOM.before, IDIOM.after, "x")).toEqual({ before: IDIOM.before, after: IDIOM.after });
    expect(decideExact(IDIOM.after, IDIOM.before, IDIOM.after, "x")).toBeNull();
    expect(() => decideExact("Tener con guantes", IDIOM.before, IDIOM.after, "x")).toThrow(/ОТКАЗ/);
    expect(STORY_DESCRIPTION.after).toContain("devolvérselo");
  });

  it("игра: меняется только clue «варежки»/«митенки», остальное байт в байт", () => {
    const raw = JSON.stringify([
      { word: "шапка", clue: "gorro", row: 0, col: 0 },
      { word: "варежки", clue: "mitones / manoplas", row: 1, col: 2 },
      { word: "митенки", clue: "mitones, guantes sin dedos", row: 3, col: 4 },
    ]);
    const out = editPuzzleWords(raw, "p");
    expect(JSON.parse(out)).toEqual([
      { word: "шапка", clue: "gorro", row: 0, col: 0 },
      { word: "варежки", clue: "mitones", row: 1, col: 2 },
      { word: "митенки", clue: "guantes sin dedos", row: 3, col: 4 },
    ]);
    expect(editPuzzleWords(out, "p")).toBeNull();
    expect(CLUES.map((c: { after: string }) => c.after)).toEqual(["mitones", "guantes sin dedos"]);
  });
});

describe("файловые копии после 7.327", () => {
  it("карточка «митенки» в копии для ботов — «guantes sin dedos», пример согласован", () => {
    const cards = JSON.parse(read("bots/data/vocabulary.json")) as Card[];
    const m = cards.filter((c) => c.russian === "митенки");
    expect(m).toHaveLength(1);
    expect(m[0].translationEs).toBe(MITENKI.translationEs.after);
    expect(m[0].exampleEs).toBe(MITENKI.exampleEs.after);
    const v = cards.find((c) => c.russian === "варежки");
    expect(v?.translationEs).toBe("mitones");
    expect(m[0].translationEs).not.toBe(v?.translationEs);
  });

  it("рассказ, идиома, субтитр, название — без manopla, с новым текстом", () => {
    const stories = read("prisma/stories-data.ts");
    expect(stories).toContain(STORY_DESCRIPTION.after);
    for (const [, to] of STORY_TEXT_EDITS as string[][]) expect(stories).toContain(to);
    expect(read("bots/data/idioms.json")).toContain(`"literalTranslation": "${IDIOM.after}"`);
    expect(read("src/lib/media/mediaData.json")).toContain('"translation": "Gorro. Mitones. Bufanda."');
    expect(read("docs/story-titles-es-2026-09-08.json")).toContain('"titleEs": "Un mitón solito"');
  });
});
