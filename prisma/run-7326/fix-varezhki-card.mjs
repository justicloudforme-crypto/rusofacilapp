/**
 * Заход 7.326 (решение владельца 29.11.2026): из перевода карточки «варежки»
 * убрать «manoplas» — в Мексике «manopla» прежде всего кастет (puño americano).
 * Остаётся «mitones». «guantes» НЕ добавляется: пример той же карточки —
 * «Зимой я всегда ношу варежки, а не перчатки.» → «…uso mitones, no guantes.»,
 * то есть карточка как раз противопоставляет варежки перчаткам (guantes).
 *
 * ЧТО МЕНЯЕТСЯ — ровно одно поле одной строки:
 *   FlashcardCard id = "v12-mittens" («варежки», A2, clothing), translationEs:
 *   «mitones / manoplas» → «mitones».
 * Файловая копия той же карточки — `bots/data/vocabulary.json` (тот же id) —
 * правится в том же PR руками.
 *
 * ПРЕДОХРАНИТЕЛИ — ОТКАЗ, ничего не пишется: строки нет; у неё другое
 * `russian`; в поле не «mitones / manoplas» и не «mitones» (кто-то правил —
 * решать руками).
 *
 * ПОРЯДОК (раздел 3.2 PROGRESS.md):
 *   1. без `--apply` — сухой прогон: «было → стало», ничего не пишет;
 *   2. `--apply` — снимок «до» в ~/rusofacil-backups/7326-varezhki-<база>-before-<время>.json
 *      (вне репозитория), одна транзакция, UPDATE с условием id + старое значение,
 *      rowsAffected = 1, перечитка «после». Повтор — «писать нечего, 0 строк».
 *   3. Откат — `--rollback=<снимок>` (сухо) и `--rollback=<снимок> --apply`:
 *      только если значение всё ещё «mitones» (чужую правку не тронет).
 *   4. `--find` — только чтение: где ещё в учебном содержимом базы есть «manopl…»
 *      (карточки, идиомы, уроки, экзамены, рассказы, субтитры, слова игр).
 *
 * База: `--local` — `dev.db`; `--db=<файл>` — копия; без них — боевая через
 * `scripts/turso-env.mjs` (`--env=$HOME/.config/rusofacilapp/turso.env`).
 * Правило 264: после записи в прод — тем же вызовом с `--local`.
 *
 * Цена чтения боевой базы: запись — 1 строка; `--find` — один проход по семи
 * таблицам (≈10 тыс. строк), печатается до первого запроса.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { readTursoEnv } from "../../scripts/turso-env.mjs";

export const CARD_ID = "v12-mittens";
export const CARD_RUSSIAN = "варежки";
export const BEFORE = "mitones / manoplas";
export const AFTER = "mitones";

export const FIND_QUERIES = [
  ["карточки", `SELECT id, russian AS label, translationEs, exampleEs FROM "FlashcardCard"`, ["translationEs", "exampleEs"]],
  ["идиомы", `SELECT id, phrase AS label, literalTranslation, spanishEquivalent, explanation, contextExampleEs FROM "Idiom"`, ["literalTranslation", "spanishEquivalent", "explanation", "contextExampleEs"]],
  ["уроки", `SELECT id, level || '-' || lessonSlug AS label, contentJson FROM "Lesson"`, ["contentJson"]],
  ["экзамены", `SELECT id, level || '/' || examSlug AS label, contentJson FROM "Exam"`, ["contentJson"]],
  ["рассказы", `SELECT id, title AS label, translationEs, description, titleEs FROM "Story"`, ["translationEs", "description", "titleEs"]],
  ["субтитры медиа", `SELECT id, mediaId AS label, subtitles, sourceNoteAppend FROM "MediaOverride"`, ["subtitles", "sourceNoteAppend"]],
  ["игры", `SELECT id, type AS label, words FROM "WordGamePuzzle"`, ["words"]],
];

const MANOPLA = /manopl\p{L}*/giu;

/** Решение по текущему значению: что писать или почему отказ. */
export function decide(row) {
  if (!row) throw new Error(`ОТКАЗ: карточки ${CARD_ID} нет`);
  if (row.russian !== CARD_RUSSIAN) throw new Error(`ОТКАЗ: у ${CARD_ID} russian = «${row.russian}», ждали «${CARD_RUSSIAN}»`);
  if (row.translationEs === AFTER) return { todo: false };
  if (row.translationEs !== BEFORE) throw new Error(`ОТКАЗ: у ${CARD_ID} translationEs = «${row.translationEs}» — не то, что ждали; решать руками`);
  return { todo: true };
}

async function connect() {
  const dbArg = process.argv.find((a) => a.startsWith("--db="))?.slice(5);
  if (dbArg) return { conn: { url: pathToFileURL(path.resolve(dbArg)).href }, where: `копия ${dbArg}`, prod: false };
  if (process.argv.includes("--local")) return { conn: { url: "file:./dev.db" }, where: "локальная dev.db", prod: false };
  const e = readTursoEnv();
  return { conn: { url: e.url, authToken: e.authToken }, where: "БОЕВАЯ база", prod: true };
}

async function readCard(db) {
  return (await db.execute({ sql: `SELECT id, russian, translationEs FROM "FlashcardCard" WHERE id = ?`, args: [CARD_ID] })).rows[0];
}

async function find(db) {
  let total = 0;
  for (const [name, sql, fields] of FIND_QUERIES) {
    let rows;
    try {
      rows = (await db.execute(sql)).rows;
    } catch (error) {
      console.log(`  ${name}: не прочитать (${error.message.split("\n")[0]})`);
      continue;
    }
    let hits = 0;
    for (const row of rows) {
      for (const f of fields) {
        const v = row[f];
        if (typeof v !== "string") continue;
        for (const m of v.matchAll(MANOPLA)) {
          hits++;
          const ctx = v.slice(Math.max(0, m.index - 40), m.index + m[0].length + 20).replace(/\s+/g, " ");
          console.log(`  ${name} ${row.id} «${String(row.label).slice(0, 40)}» .${f}: «${m[0]}» …${ctx}…`);
        }
      }
    }
    console.log(`${name}: строк ${rows.length}, «manopl…» ${hits}`);
    total += hits;
  }
  console.log(`всего «manopl…»: ${total}`);
  return 0;
}

async function rollback(db, file, apply) {
  const snap = JSON.parse(readFileSync(file, "utf-8"));
  console.log(`откат по снимку ${file} (снят ${snap.takenAt}, ${snap.where})`);
  const cur = await readCard(db);
  if (!cur) { console.log("строки нет"); return 1; }
  if (cur.translationEs === snap.before) { console.log("уже как было — откатывать нечего"); return 0; }
  if (cur.translationEs !== snap.after) { console.log(`ПРАВИЛИ ПОСЛЕ ЗАПИСИ («${cur.translationEs}») — не трогаю`); return 1; }
  console.log(`к откату: «${snap.after}» → «${snap.before}»`);
  if (!apply) { console.log("сухой откат — ничего не записано (запись: --apply)"); return 0; }
  const tx = await db.transaction("write");
  try {
    const res = await tx.execute({ sql: `UPDATE "FlashcardCard" SET "translationEs" = ? WHERE id = ? AND "translationEs" = ?`, args: [snap.before, snap.id, snap.after] });
    if (res.rowsAffected !== 1) throw new Error(`ОТКАЗ отката: rowsAffected ${res.rowsAffected}`);
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
  const back = await readCard(db);
  console.log(back.translationEs === snap.before ? `откачено, перечитка: «${back.translationEs}»` : `ПЕРЕЧИТКА НЕ СОШЛАСЬ: «${back.translationEs}»`);
  return back.translationEs === snap.before ? 0 : 1;
}

async function main() {
  const APPLY = process.argv.includes("--apply");
  const rollbackFile = process.argv.find((a) => a.startsWith("--rollback="))?.slice(11);
  const { conn, where, prod } = await connect();
  if (prod) console.log(process.argv.includes("--find") ? "БОЕВАЯ база: чтение — проход по семи таблицам (≈10 тыс. строк), только SELECT" : "БОЕВАЯ база: чтение — 1 строка");
  const db = createClient(conn);
  try {
    if (process.argv.includes("--find")) return await find(db);
    if (rollbackFile) return await rollback(db, rollbackFile, APPLY);
    const row = await readCard(db);
    const { todo } = decide(row);
    console.log(`${where}. ${CARD_ID} «${row.russian}» .translationEs = «${row.translationEs}»`);
    if (!todo) { console.log("уже «mitones» — писать нечего (0 строк)"); return 0; }
    console.log(`план: «${BEFORE}» → «${AFTER}»`);
    if (!APPLY) { console.log("сухой прогон — ничего не записано (запись: --apply)"); return 0; }

    const dir = path.join(os.homedir(), "rusofacil-backups");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `7326-varezhki-${prod ? "prod" : "local"}-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, JSON.stringify({ takenAt: new Date().toISOString(), where, table: "FlashcardCard", id: CARD_ID, field: "translationEs", row: { ...row }, before: BEFORE, after: AFTER }, null, 2), { mode: 0o600 });
    console.log(`снимок «до» (и откат по нему): ${file}`);

    const tx = await db.transaction("write");
    try {
      const res = await tx.execute({ sql: `UPDATE "FlashcardCard" SET "translationEs" = ? WHERE id = ? AND "translationEs" = ?`, args: [AFTER, CARD_ID, BEFORE] });
      if (res.rowsAffected !== 1) throw new Error(`ОТКАЗ: rowsAffected = ${res.rowsAffected}, ожидалась 1`);
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    const after = await readCard(db);
    const ok = after?.translationEs === AFTER;
    console.log(ok ? `записано, транзакция закрыта; перечитка: «${after.translationEs}»` : `ПЕРЕЧИТКА НЕ СОШЛАСЬ: «${after?.translationEs}»`);
    return ok ? 0 : 1;
  } finally {
    db.close();
  }
}

// Ничего при импорте — см. src/lib/entry-point.test.ts.
const isEntryPointHere =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPointHere) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
