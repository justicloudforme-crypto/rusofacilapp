/**
 * «MANOPLA» НЕТ В ТОМ, ЧТО УЧЕНИК ЗАУЧИВАЕТ — СТОРОЖ (решение владельца
 * 30.11.2026, заход 7.327; правило 3.16).
 *
 * ПОЧЕМУ. В Мексике «manopla» — бейсбольная перчатка или кастет (puño
 * americano). Ученикам нужно «mitón / mitones». Карточка «варежки» — 7.326;
 * подсказки 16 игр, рассказ «Одна варежка», буквальный перевод идиомы
 * «Держать в ежовых рукавицах», субтитр медиа — 7.327
 * (`prisma/run-7327/fix-manopla.mjs` для того, что лежит только в базе).
 *
 * ЧТО СМОТРИТ (так же, как `check:no-coger`).
 *   Файлы под git: уроки и экзамены (`content.json`), картинки слайдов,
 *   копии для ботов, субтитры медиа (`mediaData.json`), исходник рассказов
 *   (`prisma/stories-data.ts`), испанские названия рассказов
 *   (`docs/story-titles-es-2026-09-08.json` — из него их пишет
 *   `prisma/apply-story-titles-es.ts`), свой банк переводов (только поле
 *   `translation`: в `source`/`reason` история «было manopla» записана
 *   намеренно).
 *   База (`--db=<файл>`, по умолчанию `dev.db`; боевая — `--env=<файл ключа
 *   вне папки проекта>`, только чтение): карточки, идиомы, уроки и экзамены в
 *   базе, переводы/описания/названия рассказов, субтитры медиа, подсказки игр.
 *   Фильтр ответов внешнего переводчика — `src/lib/no-manopla-filter.ts`:
 *   поведение (формы из замера 30.11.2026) и оба места, где он стоит.
 *
 *   node scripts/check-no-manopla.mjs              # файлы + dev.db
 *   node scripts/check-no-manopla.mjs --env=$HOME/.config/rusofacilapp/turso.env   # БОЕВАЯ база
 *   node scripts/check-no-manopla.mjs --plant      # позитивный контроль
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { replaceManopla as realReplaceManopla } from "../src/lib/no-manopla-filter.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MANOPLA_RE = /manopl\p{L}*/giu;

export function findManopla(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  return [...text.matchAll(MANOPLA_RE)].map((m) => m[0]);
}

const JSON_ALL = [
  ["уроки", "src/lib/lessons/content.json"],
  ["экзамены", "src/lib/exams/content.json"],
  ["бот: карточки", "bots/data/vocabulary.json"],
  ["бот: идиомы", "bots/data/idioms.json"],
  ["бот: экзамены", "bots/data/exam_questions.json"],
  ["бот: глоссарий", "bots/data/glossary.json"],
  ["медиа: субтитры", "src/lib/media/mediaData.json"],
  ["названия рассказов", "docs/story-titles-es-2026-09-08.json"],
];
const RAW = [
  ["картинки слайдов", "src/lib/lessons/slideIcons.ts"],
  ["рассказы (исходник)", "prisma/stories-data.ts"],
];
const BATCH_DIR = "src/lib/word-bank-batches";

function walkStrings(value, at, out) {
  if (typeof value === "string") out.push([at, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, `${at}[${i}]`, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walkStrings(v, `${at}.${k}`, out);
  return out;
}

function scanFiles(root) {
  const hits = [];
  let scanned = 0;
  for (const [kind, rel] of JSON_ALL) {
    const file = path.join(root, rel);
    if (!existsSync(file)) throw new Error(`ОТКАЗ: нет файла ${rel} — сторож смотрел бы мимо`);
    for (const [at, s] of walkStrings(JSON.parse(readFileSync(file, "utf-8")), "", [])) {
      scanned++;
      for (const form of findManopla(s)) hits.push({ kind, where: `${rel}${at}`, form, text: s });
    }
  }
  for (const [kind, rel] of RAW) {
    const file = path.join(root, rel);
    if (!existsSync(file)) throw new Error(`ОТКАЗ: нет файла ${rel}`);
    readFileSync(file, "utf-8").split("\n").forEach((line, i) => {
      scanned++;
      for (const form of findManopla(line)) hits.push({ kind, where: `${rel}:${i + 1}`, form, text: line.trim() });
    });
  }
  const batches = readdirSync(path.join(root, BATCH_DIR)).filter((f) => /^batch-\d+\.json$/.test(f));
  if (batches.length === 0) throw new Error(`ОТКАЗ: в ${BATCH_DIR} нет партий`);
  for (const f of batches) {
    const rel = `${BATCH_DIR}/${f}`;
    for (const e of JSON.parse(readFileSync(path.join(root, rel), "utf-8")).entries) {
      scanned++;
      for (const form of findManopla(e.translation)) hits.push({ kind: "свой банк", where: `${rel} «${e.word}»`, form, text: e.translation });
    }
  }
  return { hits, scanned };
}

const DB_FIELDS = [
  ["карточки", `SELECT id, russian AS label, translationEs, exampleEs FROM "FlashcardCard"`, ["translationEs", "exampleEs"]],
  ["идиомы", `SELECT id, phrase AS label, literalTranslation, spanishEquivalent, explanation, contextExampleEs FROM "Idiom"`, ["literalTranslation", "spanishEquivalent", "explanation", "contextExampleEs"]],
  ["уроки в базе", `SELECT id, level || '-' || lessonSlug AS label, contentJson FROM "Lesson"`, ["contentJson"]],
  ["экзамены в базе", `SELECT id, level || '/' || examSlug AS label, contentJson FROM "Exam"`, ["contentJson"]],
  ["рассказы", `SELECT id, title AS label, translationEs, description, titleEs FROM "Story"`, ["translationEs", "description", "titleEs"]],
  ["субтитры медиа", `SELECT id, mediaId AS label, subtitles, sourceNoteAppend FROM "MediaOverride"`, ["subtitles", "sourceNoteAppend"]],
];

async function scanDb(dbFile, conn) {
  const db = createClient(conn ?? { url: pathToFileURL(dbFile).href });
  const hits = [];
  const rows = {};
  try {
    for (const [kind, sql, fields] of DB_FIELDS) {
      const res = await db.execute(sql);
      rows[kind] = res.rows.length;
      for (const r of res.rows) for (const f of fields) for (const form of findManopla(r[f])) hits.push({ kind, where: `${r.id} «${r.label}» .${f}`, form, text: String(r[f]) });
    }
    const puzzles = await db.execute(`SELECT id, type, words FROM "WordGamePuzzle"`);
    rows["подсказки игр"] = puzzles.rows.length;
    for (const p of puzzles.rows) {
      let words;
      try { words = JSON.parse(String(p.words)); } catch { throw new Error(`ОТКАЗ: WordGamePuzzle ${p.id} — words не JSON`); }
      for (const w of words) for (const form of findManopla(w.clue)) hits.push({ kind: "подсказки игр", where: `${p.id} (${p.type}) «${w.word}»`, form, text: w.clue });
    }
  } finally {
    db.close();
  }
  return { hits, rows };
}

// ------------------------------------------- фильтр внешнего переводчика
const FILTER_ROUTE = "src/app/api/dictionary/translate/route.ts";
const FILTER_READER = "src/components/stories/StoryText.tsx";

/** [ответ MyMemory, русское слово, что должно выйти] — формы из замера 30.11.2026. */
const FILTER_MUST_CHANGE = [
  ["manopla", "варежка", "mitón"],
  ["manoplas", "варежек", "mitones"],
  ["Manoplas", "рукавицы", "Mitones"],
  ["la manopla", "варежкой", "el mitón"],
  ["Una manopla infantil", "варежка", "Un mitón infantil"],
  ["unas manoplas", "варежках", "unos mitones"],
  ["manopla", "кастет", "puño americano"],
];
const FILTER_MUST_KEEP = ["mitón", "guante", "guantes sin dedos", "la mano", "manotazo"];

export function checkFilter({ replace = realReplaceManopla, root = ROOT } = {}) {
  const problems = [];
  for (const [from, russian, to] of FILTER_MUST_CHANGE) {
    const got = replace(from, { russian });
    if (got !== to) problems.push(`фильтр: «${from}» (${russian}) → «${got}», ждали «${to}»`);
  }
  for (const keep of FILTER_MUST_KEEP) {
    const got = replace(keep, { russian: "x" });
    if (got !== keep) problems.push(`фильтр: «${keep}» испорчено → «${got}»`);
  }
  const route = readFileSync(path.join(root, FILTER_ROUTE), "utf-8");
  if (!/import\s*\{[^}]*\breplaceManopla\b[^}]*\}\s*from\s*"@\/lib\/no-manopla-filter"/.test(route)) problems.push(`${FILTER_ROUTE}: replaceManopla не импортирован`);
  if (!/const clean = translation \? replaceManopla\(translation\b/.test(route)) problems.push(`${FILTER_ROUTE}: ответ MyMemory не проходит через replaceManopla`);
  if (!/translation: clean, source: "mymemory"/.test(route)) problems.push(`${FILTER_ROUTE}: наружу уходит не результат replaceManopla`);
  const reader = readFileSync(path.join(root, FILTER_READER), "utf-8");
  if (!/import\s*\{[^}]*\breplaceManopla\b[^}]*\}\s*from\s*"@\/lib\/no-manopla-filter"/.test(reader)) problems.push(`${FILTER_READER}: replaceManopla не импортирован`);
  if (!/remembered \? replaceManopla\(/.test(reader)) problems.push(`${FILTER_READER}: память вкладки показывается без replaceManopla`);
  if (!/const clean = replaceManopla\(shown\b/.test(reader)) problems.push(`${FILTER_READER}: ответ сети показывается без replaceManopla`);
  if (!/translation: clean \}/.test(reader) || !/cacheTranslation\(word, clean\)/.test(reader)) problems.push(`${FILTER_READER}: в карточку кладётся не очищенный перевод`);
  return problems;
}

export async function runCheck({ root = ROOT, dbFile, conn, filterRoot = ROOT } = {}) {
  const files = scanFiles(root);
  const defaultDb = path.join(root, "dev.db");
  const target = conn ? "БОЕВАЯ база" : dbFile ?? (existsSync(defaultDb) ? defaultDb : null);
  const db = target ? await scanDb(conn ? null : target, conn) : null;
  const filter = checkFilter({ root: filterRoot });
  return { files, db, target, filter, hits: [...files.hits, ...(db?.hits ?? [])] };
}

function report(result) {
  console.log(`файлы: строк просмотрено ${result.files.scanned}`);
  if (result.db) console.log(`база ${result.target === "БОЕВАЯ база" ? result.target : path.relative(process.cwd(), result.target) || result.target}: ${Object.entries(result.db.rows).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  else console.log("база: dev.db нет — проверены только файлы");
  for (const h of result.hits) console.log(`  «${h.form}» — ${h.kind}: ${h.where}\n      ${h.text.slice(0, 160)}`);
  console.log(`фильтр переводчика: ${result.filter.length === 0 ? `зелёный (${FILTER_MUST_CHANGE.length} замен, ${FILTER_MUST_KEEP.length} не-форм, адрес и карточка)` : "КРАСНЫЙ"}`);
  for (const p of result.filter) console.log(`  ${p}`);
}

// ---------------------------------------------------------------- подмены
const SCHEMA = [
  `CREATE TABLE "FlashcardCard" (id TEXT, russian TEXT, translationEs TEXT, exampleEs TEXT)`,
  `CREATE TABLE "Idiom" (id TEXT, phrase TEXT, literalTranslation TEXT, spanishEquivalent TEXT, explanation TEXT, contextExampleEs TEXT)`,
  `CREATE TABLE "Lesson" (id TEXT, level TEXT, lessonSlug TEXT, contentJson TEXT)`,
  `CREATE TABLE "Exam" (id TEXT, level TEXT, examSlug TEXT, contentJson TEXT)`,
  `CREATE TABLE "WordGamePuzzle" (id TEXT, type TEXT, words TEXT)`,
  `CREATE TABLE "Story" (id TEXT, title TEXT, translationEs TEXT, description TEXT, titleEs TEXT)`,
  `CREATE TABLE "MediaOverride" (id TEXT, mediaId TEXT, subtitles TEXT, sourceNoteAppend TEXT)`,
];
const CLEAN_ROWS = [
  `INSERT INTO "FlashcardCard" VALUES ('c1','варежки','mitones','En invierno siempre uso mitones, no guantes.')`,
  `INSERT INTO "FlashcardCard" VALUES ('c2','митенки','guantes sin dedos','Le encanta tejer guantes sin dedos.')`,
  `INSERT INTO "Idiom" VALUES ('i1','Держать в ежовых рукавицах','Tener con guantes de erizo','Tener a alguien en un puño','x','y')`,
  `INSERT INTO "Lesson" VALUES ('l1','a2','5','{"translation":"mitones"}')`,
  `INSERT INTO "Exam" VALUES ('e1','a2','a2-exam-1','{"right":"mitón"}')`,
  `INSERT INTO "WordGamePuzzle" VALUES ('p1','WORD_SEARCH','[{"word":"варежки","clue":"mitones"},{"word":"митенки","clue":"guantes sin dedos"}]')`,
  `INSERT INTO "Story" VALUES ('s1','Одна варежка','Liza tomó el mitón consigo. Con la mano lo colgó.','Un niño pierde un mitón.','Un mitón solito')`,
  `INSERT INTO "MediaOverride" VALUES ('m1','video-odezhda','[{"id":"line-1","ru":"Шапка. Варежки. Шарф.","es":"Gorro. Mitones. Bufanda."}]',NULL)`,
];

async function makeDb(dir, extra) {
  const file = path.join(dir, "plant.db");
  rmSync(file, { force: true });
  const db = createClient({ url: pathToFileURL(file).href });
  for (const s of SCHEMA) await db.execute(s);
  for (const s of CLEAN_ROWS) await db.execute(s);
  if (extra) await db.execute(extra);
  db.close();
  return file;
}

function copyTree(dir) {
  for (const [, rel] of [...JSON_ALL, ...RAW]) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    cpSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  cpSync(path.join(ROOT, BATCH_DIR), path.join(dir, BATCH_DIR), { recursive: true });
}

function editJson(dir, rel, fn) {
  const file = path.join(dir, rel);
  const data = JSON.parse(readFileSync(file, "utf-8"));
  fn(data);
  writeFileSync(file, JSON.stringify(data));
}

function editRaw(dir, rel, from, to) {
  const file = path.join(dir, rel);
  const s = readFileSync(file, "utf-8");
  if (!s.includes(from)) throw new Error(`подмена не легла: в ${rel} нет «${from}»`);
  writeFileSync(file, s.replace(from, to));
}

function replaceFirstString(value, needle, to) {
  let done = false;
  const visit = (v) => {
    if (done) return v;
    if (typeof v === "string" && v.includes(needle)) { done = true; return v.replace(needle, to); }
    if (Array.isArray(v)) return v.map(visit);
    if (v && typeof v === "object") { for (const k of Object.keys(v)) v[k] = visit(v[k]); return v; }
    return v;
  };
  const out = visit(value);
  if (!done) throw new Error(`подмена не легла: нет строки с «${needle}»`);
  return out;
}

const PLANTS = [
  ["медиа: «Gorro. Manoplas. Bufanda.» вернулось", (d) => editJson(d, "src/lib/media/mediaData.json", (j) => replaceFirstString(j, "Gorro. Mitones. Bufanda.", "Gorro. Manoplas. Bufanda."))],
  ["рассказ в исходнике: «dejó caer una manopla»", (d) => editRaw(d, "prisma/stories-data.ts", "dejó caer un mitón en la acera", "dejó caer una manopla en la acera")],
  ["название рассказа: «Una manopla sola»", (d) => editJson(d, "docs/story-titles-es-2026-09-08.json", (j) => replaceFirstString(j, "Un mitón solito", "Una manopla sola"))],
  ["бот: идиома «Tener con manoplas de erizo»", (d) => editJson(d, "bots/data/idioms.json", (j) => replaceFirstString(j, "Tener con guantes de erizo", "Tener con manoplas de erizo"))],
  ["бот: карточка «варежки» «mitones / manoplas»", (d) => editJson(d, "bots/data/vocabulary.json", (j) => { const c = j.find((x) => x.russian === "варежки"); if (!c) throw new Error("нет «варежки»"); c.translationEs = "mitones / manoplas"; })],
  ["свой банк: перевод «manopla (acus.)»", (d) => editJson(d, `${BATCH_DIR}/batch-06.json`, (j) => { const e = j.entries.find((x) => x.word === "варежку"); if (!e) throw new Error("нет «варежку»"); e.translation = "manopla (acus.)"; })],
  ["урок: «Manoplas» с заглавной", (d) => editJson(d, "src/lib/lessons/content.json", (j) => replaceFirstString(j, "abrigo", "Manoplas"))],
];
const DB_PLANTS = [
  ["база: перевод карточки «mitones / manoplas»", `INSERT INTO "FlashcardCard" VALUES ('x','варежки','mitones / manoplas','x')`],
  ["база: подсказка игры «mitones / manoplas»", `INSERT INTO "WordGamePuzzle" VALUES ('x','CROSSWORD','[{"word":"варежки","clue":"mitones / manoplas"}]')`],
  ["база: перевод рассказа «recogió la manopla»", `INSERT INTO "Story" VALUES ('x','Одна варежка','Recogió la manopla.','d',NULL)`],
  ["база: название рассказа «Una manopla sola»", `INSERT INTO "Story" VALUES ('x','Одна варежка','t','d','Una manopla sola')`],
  ["база: идиома «Tener con manoplas de erizo»", `INSERT INTO "Idiom" VALUES ('x','y','Tener con manoplas de erizo','w','v','u')`],
  ["база: субтитры медиа «Manoplas»", `INSERT INTO "MediaOverride" VALUES ('x','video-x','[{"id":"line-1","ru":"Варежки","es":"Manoplas"}]',NULL)`],
  ["база: урок в базе «manopla»", `INSERT INTO "Lesson" VALUES ('x','a2','5','{"t":"la manopla"}')`],
];

const FILTER_PLANTS = [
  ["фильтр отключён", { replace: (t) => t }],
  ["фильтр забывает артикль (la mitón)", { replace: (t, o) => realReplaceManopla(t, o).replace(/\bel mitón\b/g, "la mitón") }],
  ["фильтр теряет заглавную", { replace: (t, o) => realReplaceManopla(t, o).toLowerCase() }],
  ["адрес перевода отдаёт MyMemory без фильтра", { file: FILTER_ROUTE, from: /translation: clean, source: "mymemory"/, to: 'translation, source: "mymemory"' }],
  ["карточка показывает память вкладки без фильтра", { file: FILTER_READER, from: /remembered \? replaceManopla\(replaceCoger\(remembered, \{ russian: word \}\), \{ russian: word \}\)/, to: "remembered ? replaceCoger(remembered, { russian: word })" }],
  ["карточка показывает ответ сети без фильтра", { file: FILTER_READER, from: /const clean = replaceManopla\(shown, \{ russian: word \}\);/, to: "const clean = shown;" }],
];

function plantFilter(dir) {
  let failed = 0;
  const base = checkFilter({ root: ROOT });
  if (base.length !== 0) { console.log(`ОТКАЗ: фильтр уже красный без подмен — ${base.join("; ")}`); return FILTER_PLANTS.length; }
  for (const [name, p] of FILTER_PLANTS) {
    let problems;
    if (p.replace) problems = checkFilter({ replace: p.replace, root: ROOT });
    else {
      for (const rel of [FILTER_ROUTE, FILTER_READER]) {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        cpSync(path.join(ROOT, rel), path.join(dir, rel));
      }
      const file = path.join(dir, p.file);
      const src = readFileSync(file, "utf-8");
      if (!p.from.test(src)) throw new Error(`подмена не легла: в ${p.file} нет ${p.from}`);
      writeFileSync(file, src.replace(p.from, p.to));
      problems = checkFilter({ root: dir });
    }
    const ok = problems.length > 0;
    if (!ok) failed++;
    console.log(`${ok ? "красный, как надо" : "ПРОПУЩЕНО"} — ${name}${ok ? ` (${problems[0]})` : ""}`);
  }
  return failed;
}

async function plant() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "no-manopla-"));
  let failed = 0;
  try {
    copyTree(dir);
    const cleanDb = await makeDb(dir);
    const base = await runCheck({ root: dir, dbFile: cleanDb });
    if (base.hits.length !== 0) { console.log(`ОТКАЗ: чистая копия уже красная (${base.hits.length}) — подмены ничего не докажут`); report(base); return 1; }
    console.log("чистая копия (mitón/mitones, guantes sin dedos, «la mano» в базе): зелёная");
    for (const [name, fn] of PLANTS) {
      copyTree(dir);
      fn(dir);
      const r = await runCheck({ root: dir, dbFile: cleanDb });
      const ok = r.hits.length > 0;
      if (!ok) failed++;
      console.log(`${ok ? "красный, как надо" : "ПРОПУЩЕНО"} — ${name}${ok ? ` («${r.hits[0].form}»)` : ""}`);
    }
    copyTree(dir);
    for (const [name, sql] of DB_PLANTS) {
      const file = await makeDb(dir, sql);
      const r = await runCheck({ root: dir, dbFile: file });
      const ok = r.hits.length > 0;
      if (!ok) failed++;
      console.log(`${ok ? "красный, как надо" : "ПРОПУЩЕНО"} — ${name}${ok ? ` («${r.hits[0].form}»)` : ""}`);
    }
    failed += plantFilter(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const total = PLANTS.length + DB_PLANTS.length + FILTER_PLANTS.length;
  console.log(`подмен красных: ${total - failed} из ${total}`);
  return failed === 0 ? 0 : 1;
}

async function main() {
  if (process.argv.includes("--plant")) return plant();
  const dbArg = process.argv.find((a) => a.startsWith("--db="))?.slice(5);
  let conn;
  if (process.argv.some((a) => a.startsWith("--env="))) {
    const { readTursoEnv } = await import("./turso-env.mjs");
    const { url, authToken } = readTursoEnv();
    conn = { url, authToken };
  }
  const result = await runCheck({ dbFile: dbArg ? path.resolve(dbArg) : undefined, conn });
  report(result);
  if (result.filter.length > 0) {
    console.log(`\nФИЛЬТР ВНЕШНЕГО ПЕРЕВОДЧИКА СЛОМАН: ${result.filter.length}. Ученик увидит «manopla» из MyMemory (решение владельца 30.11.2026, 7.327).`);
    return 1;
  }
  if (result.hits.length > 0) {
    console.log(`\nНАЙДЕНО «manopla» в учебном содержимом: ${result.hits.length}. В Мексике это кастет или бейсбольная перчатка — только «mitón / mitones» (решение владельца 30.11.2026, PROGRESS.md 3.16).`);
    return 1;
  }
  console.log("«manopla» в учебном содержимом нет");
  return 0;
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
