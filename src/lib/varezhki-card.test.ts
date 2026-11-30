/**
 * Заход 7.326 (решение владельца 29.11.2026): в переводе карточки «варежки»
 * нет «manoplas» (в Мексике manopla — кастет), остаётся «mitones».
 * Боевую базу правит `prisma/run-7326/fix-varezhki-card.mjs`; здесь —
 * файловая копия карточки и предохранители скрипта.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AFTER, BEFORE, CARD_ID, decide } from "../../prisma/run-7326/fix-varezhki-card.mjs";

type Card = { id: string; russian: string; translationEs: string; exampleEs: string };

describe("карточка «варежки» без manopla (7.326)", () => {
  const cards = JSON.parse(readFileSync(path.join(process.cwd(), "bots/data/vocabulary.json"), "utf-8")) as Card[];

  it("файловая копия карточки — «mitones», «manopla» нет", () => {
    const card = cards.find((c) => c.id === CARD_ID);
    expect(card?.russian).toBe("варежки");
    expect(card?.translationEs).toBe("mitones");
    expect(AFTER).toBe("mitones");
    expect(BEFORE).toContain("manoplas");
  });

  it("ни в одной карточке файловой копии нет «manopla»", () => {
    expect(cards.filter((c) => /manopl/i.test(`${c.translationEs} ${c.exampleEs}`)).map((c) => c.id)).toEqual([]);
  });

  it("скрипт пишет только из «mitones / manoplas», повтор — 0, чужое значение — отказ", () => {
    expect(decide({ russian: "варежки", translationEs: BEFORE })).toEqual({ todo: true });
    expect(decide({ russian: "варежки", translationEs: AFTER })).toEqual({ todo: false });
    expect(() => decide({ russian: "варежки", translationEs: "guantes" })).toThrow(/ОТКАЗ/);
    expect(() => decide({ russian: "перчатки", translationEs: BEFORE })).toThrow(/ОТКАЗ/);
    expect(() => decide(undefined)).toThrow(/ОТКАЗ/);
  });
});
