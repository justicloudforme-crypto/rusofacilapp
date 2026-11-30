/**
 * Заход 7.327 (решения владельца 30.11.2026): «manopla» → «mitón / mitones»
 * во всём учебном содержимом базы + карточка «митенки» → «guantes sin dedos».
 *
 * ПОЧЕМУ. В Мексике «manopla» — бейсбольная перчатка или кастет (puño
 * americano); ученикам нужно «mitón / mitones» (правило 3.16, 7.326/7.327).
 * А «mitones» стояло у двух русских слов сразу — «варежки» и «митенки»;
 * владелец развёл их: «митенки» = «guantes sin dedos».
 *
 * ЧТО МЕНЯЕТСЯ — только эти поля (перепись по боевой базе 30.11.2026):
 *   1. WordGamePuzzle.words — подсказка слова «варежки» «mitones / manoplas»
 *      → «mitones» (16 игр: 9 филвордов, 7 кроссвордов);
 *   2. WordGamePuzzle.words — подсказка слова «митенки» «mitones, guantes sin
 *      dedos» → «guantes sin dedos» (9 филвордов; копия перевода карточки,
 *      как у «варежки» в п. 1);
 *   3. Story «Одна варежка» (B1): translationEs (10 мест), description и
 *      titleEs «Una manopla sola» → «Un mitón solito»; mitón — мужской род,
 *      поэтому вместе с ним меняются местоимения и прилагательные
 *      (la → lo, verla → verlo, solitaria → solitario, suya → suyo,
 *      sin una → sin uno, devolvérsela → devolvérselo). Русский текст и
 *      озвучка не трогаются (испанский перевод не озвучен);
 *   4. Idiom «Держать в ежовых рукавицах» .literalTranslation «Tener con
 *      manoplas de erizo» → «Tener con guantes de erizo» (смысловой перевод
 *      spanishEquivalent уже есть — не трогается);
 *   5. FlashcardCard «митенки» .translationEs «mitones, guantes sin dedos» →
 *      «guantes sin dedos» и .exampleEs «…tejer mitones…» → «…tejer guantes
 *      sin dedos…» (пример согласован с переводом).
 * Субтитр «Gorro. Manoplas. Bufanda.» живёт только в файле
 * `src/lib/media/mediaData.json` (накладки в базе нет) — правится в PR руками.
 *
 * ПРЕДОХРАНИТЕЛИ — ОТКАЗ всего прогона, ничего не пишется: поле не равно ни
 * «было», ни «стало» (кто-то правил — решать руками); замена в рассказе
 * легла не ровно один раз; после правки в поле осталось «manopl…»; в игре
 * после правки JSON изменился не только в подсказке нужного слова.
 * Повторный запуск — «писать нечего, 0 полей».
 *
 * ПОРЯДОК (раздел 3.2 PROGRESS.md): без `--apply` — сухой прогон; `--apply` —
 * снимок полных значений «до» и «после» в ~/rusofacil-backups/7327-manopla-
 * <база>-before-<время>.json (вне репозитория), ОДНА транзакция, каждый
 * UPDATE с условием id + старое значение, rowsAffected = 1, перечитка.
 * Откат — `--rollback=<снимок>` (сухо) и `--rollback=<снимок> --apply`:
 * только там, где значение всё ещё равно записанному (чужую правку не тронет).
 *
 * База: `--local` — `dev.db`; `--db=<файл>` — копия; без них — боевая через
 * `scripts/turso-env.mjs` (`--env=$HOME/.config/rusofacilapp/turso.env`).
 * Правило 264: после записи в прод — тем же вызовом с `--local`. Рассказ
 * ищется по (title, level), не по id (правило 3.2). Локально у рассказов
 * нет `titleEs` (NULL) — пустое поле пропускается.
 *
 * Цена чтения боевой базы: WordGamePuzzle — только строки, где есть одна из
 * двух подсказок (LIKE, ≈25), + 1 рассказ + 1 идиома + 1 карточка.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { readTursoEnv } from "../../scripts/turso-env.mjs";

export const MANOPLA_RE = /manopl\p{L}*/giu;

export const CLUES = [
  { word: "варежки", before: "mitones / manoplas", after: "mitones" },
  { word: "митенки", before: "mitones, guantes sin dedos", after: "guantes sin dedos" },
];

export const STORY = { title: "Одна варежка", level: "B1" };
export const STORY_TITLE_ES = { before: "Una manopla sola", after: "Un mitón solito" };
export const STORY_DESCRIPTION = {
  before: "Un niño pierde una manopla en la calle una tarde de invierno, y una cadena de desconocidos, cada uno a su manera, intenta devolvérsela antes de que llegue a casa.",
  after: "Un niño pierde un mitón en la calle una tarde de invierno, y una cadena de desconocidos, cada uno a su manera, intenta devolvérselo antes de que llegue a casa.",
};
/** Замены в переводе рассказа: каждая обязана лечь ровно один раз. */
export const STORY_TEXT_EDITS = [
  ["dejó caer una manopla en la acera.", "dejó caer un mitón en la acera."],
  ["recogió la manopla e intentó alcanzar", "recogió el mitón e intentó alcanzar"],
  ["Colgó la manopla en la verja del patio más cercano, para que pudiera verla quien", "Colgó el mitón en la verja del patio más cercano, para que pudiera verlo quien"],
  ["notó la manopla en la verja y pensó que alguien la había perdido.", "notó el mitón en la verja y pensó que alguien lo había perdido."],
  ["Liza tomó la manopla consigo,", "Liza tomó el mitón consigo,"],
  ["si algún niño había perdido una manopla,", "si algún niño había perdido un mitón,"],
  ["dejó la manopla en el alféizar de una juguetería, junto a la ventana, donde seguro alguien la notaría.", "dejó el mitón en el alféizar de una juguetería, junto a la ventana, donde seguro alguien lo notaría."],
  ["vio la manopla infantil solitaria y le preguntó a cada niño que entró ese día si era suya.", "vio el mitón infantil solitario y le preguntó a cada niño que entró ese día si era suyo."],
  ["buscaba la manopla de su hijo, porque él había vuelto a casa sin una—,", "buscaba el mitón de su hijo, porque él había vuelto a casa sin uno—,"],
  ["ya habían llevado la manopla,", "ya habían llevado el mitón,"],
];

export const IDIOM = {
  id: "idiom-c13-derzhat-v-ezhovyh-rukavitsah",
  phrase: "Держать в ежовых рукавицах",
  before: "Tener con manoplas de erizo",
  after: "Tener con guantes de erizo",
};

export const MITENKI = {
  russian: "митенки",
  translationEs: { before: "mitones, guantes sin dedos", after: "guantes sin dedos" },
  exampleEs: {
    before: "En invierno le encanta tejer mitones para toda la familia.",
    after: "En invierno le encanta tejer guantes sin dedos para toda la familia.",
  },
};

/** Перевод рассказа «стало» из «было»; ОТКАЗ, если замена легла не ровно один раз. */
export function editStoryText(text) {
  let out = text;
  for (const [from, to] of STORY_TEXT_EDITS) {
    const n = out.split(from).length - 1;
    if (n !== 1) throw new Error(`ОТКАЗ: в переводе рассказа «${from.slice(0, 50)}…» встречается ${n} раз, ждали 1`);
    out = out.replace(from, to);
  }
  const left = out.match(MANOPLA_RE);
  if (left) throw new Error(`ОТКАЗ: после замен в рассказе осталось ${left.join(", ")}`);
  return out;
}

/** Решение по полю с точным «было/стало»: null — уже сделано; иначе {before, after}; иначе ОТКАЗ. */
export function decideExact(value, before, after, where) {
  if (value === after) return null;
  if (value === before) return { before, after };
  throw new Error(`ОТКАЗ: ${where} = «${String(value).slice(0, 80)}» — ни «было», ни «стало»; решать руками`);
}

/** Подсказки игры: новый JSON-текст или null (нечего менять). Меняется только `clue` нужных слов. */
export function editPuzzleWords(raw, where) {
  const words = JSON.parse(raw);
  let changed = 0;
  let out = raw;
  for (const c of CLUES) {
    const hits = words.filter((w) => w.word === c.word && w.clue === c.before).length;
    if (hits === 0) continue;
    const needle = `"word":"${c.word}","clue":"${c.before}"`;
    const n = out.split(needle).length - 1;
    if (n !== hits) throw new Error(`ОТКАЗ: ${where} — подсказка «${c.word}» в JSON записана не как ждали (${n} из ${hits})`);
    out = out.split(needle).join(`"word":"${c.word}","clue":"${c.after}"`);
    changed += hits;
  }
  if (changed === 0) return null;
  const a = JSON.parse(raw);
  const b = JSON.parse(out);
  if (a.length !== b.length) throw new Error(`ОТКАЗ: ${where} — сменилось число слов`);
  a.forEach((w, i) => {
    const { clue: c1, ...r1 } = w;
    const { clue: c2, ...r2 } = b[i];
    if (JSON.stringify(r1) !== JSON.stringify(r2)) throw new Error(`ОТКАЗ: ${where} — поменялось не только clue`);
    if (c1 !== c2 && !CLUES.some((c) => c.word === w.word && c.before === c1 && c.after === c2)) throw new Error(`ОТКАЗ: ${where} — чужая подсказка «${w.word}»`);
  });
  if (out.match(MANOPLA_RE)) throw new Error(`ОТКАЗ: ${where} — после правки осталось «manopl…»`);
  return out;
}

/** План: список полей {table, id, label, field, before, after}. */
export async function buildPlan(db) {
  const plan = [];
  const games = await db.execute(`SELECT id, type, words FROM "WordGamePuzzle" WHERE words LIKE '%"clue":"mitones / manoplas"%' OR words LIKE '%"clue":"mitones, guantes sin dedos"%' ORDER BY id`);
  for (const g of games.rows) {
    const after = editPuzzleWords(String(g.words), `WordGamePuzzle ${g.id}`);
    if (after) plan.push({ table: "WordGamePuzzle", id: String(g.id), label: String(g.type), field: "words", before: String(g.words), after });
  }

  const stories = (await db.execute({ sql: `SELECT id, title, translationEs, description, titleEs FROM "Story" WHERE title = ? AND level = ?`, args: [STORY.title, STORY.level] })).rows;
  if (stories.length !== 1) throw new Error(`ОТКАЗ: рассказов «${STORY.title}» ${STORY.level} — ${stories.length}, ждали 1`);
  const s = stories[0];
  const label = `${STORY.title} ${STORY.level}`;
  const text = String(s.translationEs);
  if (text.match(MANOPLA_RE)) plan.push({ table: "Story", id: String(s.id), label, field: "translationEs", before: text, after: editStoryText(text) });
  else if (!STORY_TEXT_EDITS.every(([, to]) => text.includes(to))) throw new Error("ОТКАЗ: перевод рассказа без manopla, но и не наш «стало» — решать руками");
  const d = decideExact(s.description, STORY_DESCRIPTION.before, STORY_DESCRIPTION.after, "Story.description");
  if (d) plan.push({ table: "Story", id: String(s.id), label, field: "description", ...d });
  if (s.titleEs !== null) {
    const t = decideExact(s.titleEs, STORY_TITLE_ES.before, STORY_TITLE_ES.after, "Story.titleEs");
    if (t) plan.push({ table: "Story", id: String(s.id), label, field: "titleEs", ...t });
  }

  const idiom = (await db.execute({ sql: `SELECT id, phrase, literalTranslation, spanishEquivalent FROM "Idiom" WHERE id = ?`, args: [IDIOM.id] })).rows[0];
  if (!idiom || idiom.phrase !== IDIOM.phrase) throw new Error(`ОТКАЗ: идиомы ${IDIOM.id} «${IDIOM.phrase}» нет`);
  if (!idiom.spanishEquivalent) throw new Error("ОТКАЗ: у идиомы нет смыслового перевода — по заданию нужен «llevar con mano dura», решать руками");
  const i = decideExact(idiom.literalTranslation, IDIOM.before, IDIOM.after, "Idiom.literalTranslation");
  if (i) plan.push({ table: "Idiom", id: IDIOM.id, label: IDIOM.phrase, field: "literalTranslation", ...i });

  const cards = (await db.execute({ sql: `SELECT id, russian, translationEs, exampleEs FROM "FlashcardCard" WHERE russian = ? ORDER BY id`, args: [MITENKI.russian] })).rows;
  if (cards.length !== 1) throw new Error(`ОТКАЗ: карточек «${MITENKI.russian}» ${cards.length}, ждали 1`);
  for (const field of ["translationEs", "exampleEs"]) {
    const x = decideExact(cards[0][field], MITENKI[field].before, MITENKI[field].after, `FlashcardCard.${field}`);
    if (x) plan.push({ table: "FlashcardCard", id: String(cards[0].id), label: MITENKI.russian, field, ...x });
  }
  return plan;
}

function printPlan(plan) {
  const by = {};
  for (const p of plan) by[`${p.table}.${p.field}`] = (by[`${p.table}.${p.field}`] ?? 0) + 1;
  for (const p of plan) {
    if (p.table === "WordGamePuzzle") continue;
    if (p.field === "translationEs" && p.table === "Story") { console.log(`  Story «${p.label}» .translationEs: ${STORY_TEXT_EDITS.length} замен`); continue; }
    console.log(`  ${p.table} «${p.label}» .${p.field}: «${p.before}» → «${p.after}»`);
  }
  const games = plan.filter((p) => p.table === "WordGamePuzzle");
  if (games.length) console.log(`  WordGamePuzzle: ${games.length} игр (${games.map((g) => g.label).filter((t, k, a) => a.indexOf(t) === k).map((t) => `${t} ${games.filter((g) => g.label === t).length}`).join(", ")})`);
  for (const c of CLUES) {
    const n = games.reduce((acc, g) => acc + (g.before.split(`"word":"${c.word}","clue":"${c.before}"`).length - 1), 0);
    console.log(`    подсказка «${c.word}»: «${c.before}» → «${c.after}» — ${n}`);
  }
  console.log(`полей к записи: ${plan.length} (${Object.entries(by).map(([k, n]) => `${k} ${n}`).join(", ") || "—"})`);
}

async function connect() {
  const dbArg = process.argv.find((a) => a.startsWith("--db="))?.slice(5);
  if (dbArg) return { conn: { url: pathToFileURL(path.resolve(dbArg)).href }, where: `копия ${dbArg}`, prod: false };
  if (process.argv.includes("--local")) return { conn: { url: "file:./dev.db" }, where: "локальная dev.db", prod: false };
  const e = readTursoEnv();
  return { conn: { url: e.url, authToken: e.authToken }, where: "БОЕВАЯ база", prod: true };
}

async function rollback(db, file, apply) {
  const snap = JSON.parse(readFileSync(file, "utf-8"));
  console.log(`откат по снимку ${file} (снят ${snap.takenAt}, ${snap.where}), полей: ${snap.rows.length}`);
  const todo = [];
  for (const r of snap.rows) {
    const cur = (await db.execute({ sql: `SELECT "${r.field}" AS v FROM "${r.table}" WHERE id = ?`, args: [r.id] })).rows[0];
    if (!cur) console.log(`  строки нет: ${r.table} ${r.id}`);
    else if (cur.v === r.before) console.log(`  уже как было: ${r.table} ${r.id}.${r.field}`);
    else if (cur.v !== r.after) console.log(`  ПРАВИЛИ ПОСЛЕ ЗАПИСИ — не трогаю: ${r.table} ${r.id}.${r.field}`);
    else todo.push(r);
  }
  console.log(`к откату: ${todo.length}`);
  if (!apply || todo.length === 0) { if (!apply) console.log("сухой откат — ничего не записано (запись: --apply)"); return 0; }
  const tx = await db.transaction("write");
  try {
    for (const r of todo) {
      const res = await tx.execute({ sql: `UPDATE "${r.table}" SET "${r.field}" = ? WHERE id = ? AND "${r.field}" = ?`, args: [r.before, r.id, r.after] });
      if (res.rowsAffected !== 1) throw new Error(`ОТКАЗ отката: ${r.table} ${r.id}.${r.field} — rowsAffected ${res.rowsAffected}`);
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback();
    throw error;
  }
  console.log(`откачено полей: ${todo.length}, транзакция закрыта`);
  return 0;
}

async function main() {
  const APPLY = process.argv.includes("--apply");
  const rollbackFile = process.argv.find((a) => a.startsWith("--rollback="))?.slice(11);
  const { conn, where, prod } = await connect();
  if (prod) console.log("БОЕВАЯ база: чтение — игры с двумя подсказками (≈25 строк) + рассказ + идиома + карточка");
  const db = createClient(conn);
  try {
    if (rollbackFile) return await rollback(db, rollbackFile, APPLY);
    const plan = await buildPlan(db);
    console.log(`${where}.`);
    printPlan(plan);
    if (plan.length === 0) { console.log("всё уже исправлено — писать нечего (0 полей)"); return 0; }
    if (!APPLY) { console.log("сухой прогон — ничего не записано (запись: --apply)"); return 0; }

    const dir = path.join(os.homedir(), "rusofacil-backups");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `7327-manopla-${prod ? "prod" : "local"}-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(file, JSON.stringify({ takenAt: new Date().toISOString(), where, rows: plan }, null, 2), { mode: 0o600 });
    console.log(`снимок «до» (и откат по нему): ${file}`);

    const tx = await db.transaction("write");
    try {
      for (const p of plan) {
        const res = await tx.execute({ sql: `UPDATE "${p.table}" SET "${p.field}" = ? WHERE id = ? AND "${p.field}" = ?`, args: [p.after, p.id, p.before] });
        if (res.rowsAffected !== 1) throw new Error(`ОТКАЗ: ${p.table} ${p.id}.${p.field} — rowsAffected = ${res.rowsAffected}, ожидалась 1`);
      }
      await tx.commit();
    } catch (error) {
      await tx.rollback();
      throw error;
    }
    console.log(`записано полей: ${plan.length}, транзакция закрыта`);

    let bad = 0;
    for (const p of plan) {
      const r = (await db.execute({ sql: `SELECT "${p.field}" AS v FROM "${p.table}" WHERE id = ?`, args: [p.id] })).rows[0];
      if (!r || r.v !== p.after) { bad++; console.log(`  СВЕРКА НЕ СОШЛАСЬ: ${p.table} ${p.id}.${p.field}`); }
    }
    console.log(bad === 0 ? `сверка «после»: ${plan.length} из ${plan.length} — новое значение` : `сверка «после»: расхождений ${bad}`);
    return bad === 0 ? 0 : 1;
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
