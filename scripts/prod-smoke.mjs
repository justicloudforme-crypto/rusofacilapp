// ЖИВОЙ ПРОД ПОСЛЕ ВЫКАТА — НАСТОЯЩИМ БРАУЗЕРОМ, ГОСТЕМ, ТОЛЬКО ЧТЕНИЕ.
//
// ЗАЧЕМ. Всё, что стоит на пути мержа, отвечает на вопрос «сломает ли этот
// PR сайт». Ни одна проверка не отвечает на вопрос «работает ли сайт
// ПРЯМО СЕЙЧАС», и это стоило двух аварий. 29.08.2026 все 240 страниц
// уроков отдавали пустое «Something went wrong» ПРИ HTTP 200 и полном
// корректном HTML (инцидент №1 в PROGRESS.md 2.1): 455 зелёных тестов и
// обход 1908 URL этого не увидели, потому что отказ жил в React на
// клиенте. 11.09.2026 на проде кончилась квота чтений Turso. Про обе
// владелец узнал глазами.
//
// ПОЭТОМУ ЗДЕСЬ БРАУЗЕР, А НЕ curl. Страница считается живой только если
// после гидратации в ней есть УЗНАВАЕМЫЙ ПРИЗНАК СОДЕРЖИМОГО, на экране
// нет текста границы ошибок и в консоли нет ни одного необработанного
// исключения. «Ответ 200» сам по себе не значит ничего — ровно это и
// показал инцидент №1.
//
// ПРИЗНАКИ БЕРУТСЯ ИЗ КОДА, А НЕ ПРИДУМЫВАЮТСЯ. Заголовки страниц
// читаются из `src/dictionaries/es.json` и `ru.json` — из тех же строк,
// которые рисует сам сайт. Придуманный признак — это ложная тревога на
// первой же правке текста.
//
// ЧЕГО ЭТОТ ПРОГОН НЕ ДЕЛАЕТ. Не входит в аккаунты, не регистрируется, не
// отвечает на карточки и вообще не делает ни одного не-GET запроса:
// с 17.09.2026 (заход 7.204) ответ в карточке СТАВИТ ДЕНЬ ЗАНЯТИЯ, и
// сторож доступности, который ставит живым людям дни, — это не измерение,
// а порча данных. Ни одной записи в базу.
//
// ЛОЖНЫХ ТРЕВОГ БЫТЬ НЕ ДОЛЖНО. Страница объявляется упавшей только
// после ВТОРОЙ неудачи, разделённой паузой (--retry-delay-ms, по
// умолчанию 45 с). Разовый таймаут холодной функции — не авария.
//
//   node scripts/prod-smoke.mjs                      # против живого прода
//   node scripts/prod-smoke.mjs --base=http://…      # против чего угодно
//   node scripts/prod-smoke.mjs --plant              # позитивный контроль
//   node scripts/prod-smoke.mjs --engine=webkit --list=webkit          # движок iPhone, короткий список
//   node scripts/prod-smoke.mjs --plant --engine=webkit               # контроль тем же движком
//
// ДВИЖОК iPHONE (7.293, долг 238). WebKit гоняется по КОРОТКОМУ списку
// (`webkitTargets()`: главные /es и /ru, урок, рассказ, «не найдено») и
// только после выката и раз в сутки, а не каждый час: отказы, которые бывают
// только в WebKit, в этом репозитории уже были (7.47, 7.52 — `MediaRecorder`
// и WebM), а полный список вторым движком удвоил бы цену прогона в чтениях
// боевой базы. Контекст — iPhone 13 (ширина экрана и сенсор как у телефона).
import { chromium, webkit, devices } from "playwright";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Ни одна строка этого файла не должна исполняться от того, что его
// кто-то импортировал — то же правило и та же вставленная форма, что в
// scripts/check-brand-name.mjs; разбор случая, ради которого правило
// заведено, — в src/lib/entry-point.ts.
const IS_ENTRY_POINT = process.argv[1]
  ? import.meta.url === pathToFileURL(process.argv[1]).href
  : false;


const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const BASE = (arg("base", "https://rusofacilapp.com")).replace(/\/$/, "");
const ENGINE = arg("engine", "chromium");
const LIST = arg("list", "full");
const RETRY_DELAY_MS = Number(arg("retry-delay-ms", "45000"));
const OUT_DIR = arg("out", "smoke-artifacts");
const NAV_TIMEOUT_MS = Number(arg("nav-timeout-ms", "45000"));

/** Текст границы ошибок. Первые два — наши собственные (`src/app/**\/error.tsx`
 *  и `src/app/global-error.tsx`), третий и четвёртый — то, что показывает
 *  Next.js и React БЕЗ наших границ: ровно это и видели люди 29.08.2026. */
const ERROR_ON_SCREEN = [
  "Algo salió mal",
  "Что-то пошло не так",
  "Application error",
  "Something went wrong",
];

/** Бесплатный рассказ. Оба бесплатных взяты из боевой базы 17.09.2026
 *  (`SELECT id, title FROM Story WHERE isPremium = 0` → «Репка» и
 *  «Снегурочка»); здесь первый. Платный рассказ гостю показал бы замок, и
 *  признак содержимого пришлось бы писать про замок, а не про текст. */
const FREE_STORY_ID = "cmsxtq13w000cqwnc466c87es";
const FREE_STORY_TITLE = "Репка";

/** Адрес «не найдено» (7.293, долг 238): маршрут рассказа СОВПАДАЕТ, а
 *  рассказа с таким id нет — страница сама зовёт `notFound()` и рисует
 *  `[lang]/not-found.tsx` (долг 133, PR #530). Это не новый адрес сайта, а
 *  заведомо несуществующий: ответ обязан быть 404 со своим заголовком, а не
 *  200 («мягкий 404») и не граница ошибок. */
const NOT_FOUND_PATH = "/es/stories/rf-smoke-no-such-story";

/** Бесплатная категория словаря — первая в карте сайта. */
const VOCABULARY_CATEGORY = "comida";

/** Слово, по которому узнаётся живой ответ `/api/health`. Тот же литерал
 *  объявлен в `src/app/api/health/route.ts`; их сличает сторож
 *  `npm run check:health-route`. */
const HEALTH_OK_TOKEN = "RF-OK";

/** Чем проверка представляется серверу. Написание НЕ брендовое и
 *  намеренно — ровно по той же причине, что и токен оболочки
 *  (`src/lib/native-shell-token.ts`): имя продукта пишется «RusoFácilapp»,
 *  «á» в заголовок HTTP не кладётся, а написать то же имя без диакритики
 *  запрещает `npm run check:brand` по всему репозиторию. Стоило одного
 *  красного CI 17.09.2026: локально `verify` был зелёным, потому что
 *  сторож смотрит ОТСЛЕЖИВАЕМЫЕ файлы, а новый файл в тот момент ещё не
 *  был добавлен в индекс. */
const SMOKE_USER_AGENT = "RFProdSmoke";

/** Слово первой партии своего банка переводов (долг 171,
 *  `src/lib/word-bank-batches/batch-01.json`) и признак ответа из банка. */
const WORD_BANK_PROBE = "почти";
const WORD_BANK_PROBE_TOKEN = '"source":"lesson"';
/** Слово второй партии (список, утверждённый владельцем 26.11.2026, заход 7.314,
 *  `batch-02.json`): «мораль» обязана прийти из банка ровно утверждённым переводом —
 *  признак сличает и перевод, и источник (у MyMemory источник «mymemory»). */
const WORD_BANK_PROBE_2 = "мораль";
const WORD_BANK_PROBE_2_TOKEN = '"translation":"moraleja","source":"lesson"';
/** Слово третьей партии (список 7.315, утверждён владельцем 27.11.2026, заход 7.316,
 *  `batch-03.json`): «старуха» — строка с поправкой владельца («anciana» первой), поэтому
 *  проба заодно видит, что на проде именно поправленный перевод, а не исходное предложение. */
const WORD_BANK_PROBE_3 = "старуха";
const WORD_BANK_PROBE_3_TOKEN = '"translation":"anciana, vieja","source":"lesson"';
/** Слово четвёртой партии (формы «брать / взять», задание владельца 7.323, `batch-04.json`):
 *  до партии «взяли» уходило во внешний переводчик и показывалось как «¡Pasé!» — проба видит,
 *  что на проде ответ из банка, через tomar / agarrar. */
const WORD_BANK_PROBE_4 = "взяли";
const WORD_BANK_PROBE_4_TOKEN = '"translation":"tomaron, agarraron","source":"lesson"';
/** Слова пятой партии (список 7.323, утверждён владельцем 29.11.2026 кроме 12 спорных, заход 7.324,
 *  `batch-05.json`): до партии внешний переводчик отвечал «девочки» → «En el país», «квартиру» →
 *  «por apartamento», «вспомнил» → «recordó»; проба видит утверждённый перевод из банка. */
const WORD_BANK_PROBE_5 = ["девочки", "квартиру", "вспомнил"];
const WORD_BANK_PROBE_5_TOKENS = [
  '"translation":"niña (gen.), niñas","source":"lesson"',
  '"translation":"departamento (acus.)","source":"lesson"',
  '"translation":"recordó, se acordó (masc.)","source":"lesson"',
];
/** Слова шестой партии (заход 7.325, решение владельца 30.11.2026: утверждено всё, что прошло вторую
 *  проверку, `batch-06.json`): до партии внешний переводчик отвечал «недавно» → «recientemente», «курьер» →
 *  «Mensajero», а два слова, возвращённых из отложенных партии 5 с исправленным переводом, — «собаку» →
 *  «un perro», «небольшой» → «diminuto»; проба видит утверждённый перевод из банка (источник «lesson»). */
const WORD_BANK_PROBE_6 = ["недавно", "курьер", "собаку", "небольшой"];
const WORD_BANK_PROBE_6_TOKENS = [
  '"translation":"recientemente, hace poco","source":"lesson"',
  '"translation":"repartidor, mensajero","source":"lesson"',
  '"translation":"perro (acus.)","source":"lesson"',
  '"translation":"pequeño, pequeña","source":"lesson"',
];
/** Слова седьмой партии (заход 7.328, решение владельца: утверждено всё, что прошло вторую проверку,
 *  `batch-07.json`): до партии внешний переводчик отвечал «мастерская» → «Bordado» (неверно), «гостиной» →
 *  «salón» (не по-мексикански), «блокнот» → «Bloc de notas», «начинается» → «comienza» (кандидат из записи
 *  7.325); проба видит утверждённый перевод из банка (источник «lesson»). */
const WORD_BANK_PROBE_7 = ["начинается", "мастерская", "блокнот", "гостиной"];
const WORD_BANK_PROBE_7_TOKENS = [
  '"translation":"empieza, comienza","source":"lesson"',
  '"translation":"taller","source":"lesson"',
  '"translation":"libreta","source":"lesson"',
  '"translation":"sala (gen./dat./prep.)","source":"lesson"',
];
/** Слова восьмой партии (заход 7.329, решение владельца: утверждено всё, что прошло вторую проверку,
 *  `batch-08.json`): до партии внешний переводчик отвечал «бутерброд» → «bocadillo» (так в Испании, в Мексике —
 *  sándwich), «торт» → «tarta» (в Мексике — pastel), «куртку» → «una chaqueta» (в Мексике — chamarra), «итоге» →
 *  «total» (неверно: «в итоге» = al final); проба видит утверждённый перевод из банка (источник «lesson»). */
const WORD_BANK_PROBE_8 = ["бутерброд", "торт", "куртку", "итоге"];
const WORD_BANK_PROBE_8_TOKENS = [
  '"translation":"sándwich","source":"lesson"',
  '"translation":"pastel","source":"lesson"',
  '"translation":"chamarra (acus.)","source":"lesson"',
  '"translation":"al final, finalmente (в итоге)","source":"lesson"',
];
/** Карточка «варежки» (решение владельца 29.11.2026, заход 7.326): «manoplas» убрано из перевода
 *  (в Мексике manopla — кастет), запись в боевую базу — `prisma/run-7326/fix-varezhki-card.mjs`. Ответ
 *  перевода живёт на CDN до 7 дней; выкат сбрасывает кеш, и проба видит новое значение из карточки. */
const VAREZHKI_PROBE = "варежки";
const VAREZHKI_PROBE_TOKEN = '"translation":"mitones","source":"flashcard"';
/** Карточка «митенки» (решение владельца 30.11.2026, заход 7.327): «mitones, guantes sin dedos» →
 *  «guantes sin dedos», чтобы «варежки» и «митенки» не переводились одинаково. Запись в боевую базу —
 *  `prisma/run-7327/fix-manopla.mjs`; ответ живёт на CDN до 7 дней, выкат сбрасывает кеш. */
const MITENKI_PROBE = "митенки";
const MITENKI_PROBE_TOKEN = '"translation":"guantes sin dedos","source":"flashcard"';

function dictionary(lang) {
  return JSON.parse(readFileSync(`src/dictionaries/${lang}.json`, "utf-8"));
}

/** Список целей. Каждая — «что открыть» и «по чему видно, что оно живое».
 *  Заголовки приходят из словаря интерфейса, а не из этого файла. */
export function targets() {
  const es = dictionary("es");
  const ru = dictionary("ru");
  const exact = (s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

  return [
    { name: "главная /es", path: "/es", h1: exact(es.home.heroTitle), links: { sel: 'a[href^="/es/"]', min: 3 } },
    { name: "главная /ru", path: "/ru", h1: exact(ru.home.heroTitle), links: { sel: 'a[href^="/ru/"]', min: 3 } },
    { name: "каталог курсов", path: "/es/courses", h1: exact(es.courses.pageTitle), links: { sel: 'a[href^="/es/courses/"]', min: 4 } },
    { name: "бесплатный урок A1/1", path: "/es/courses/a1/1", h1: /\S/, links: { sel: "h2", min: 1 } },
    { name: "словарь", path: "/es/vocabulary", h1: exact(es.vocabulary.pageTitle), links: { sel: 'a[href^="/es/vocabulary/"]', min: 5 } },
    { name: `категория словаря /${VOCABULARY_CATEGORY}`, path: `/es/vocabulary/${VOCABULARY_CATEGORY}`, h1: /\S/, links: { sel: "h2", min: 1 } },
    { name: "каталог рассказов", path: "/es/stories", h1: exact(es.stories.pageTitle), links: { sel: 'a[href^="/es/stories/"]', min: 5 } },
    { name: `бесплатный рассказ «${FREE_STORY_TITLE}»`, path: `/es/stories/${FREE_STORY_ID}`, h1: exact(FREE_STORY_TITLE), links: { sel: "h2", min: 1 } },
    { name: "игры", path: "/es/word-games", h1: exact(es.nav.wordGames), links: { sel: 'a[href^="/es/word-games/"]', min: 3 } },
    { name: "вход", path: "/es/login", h1: exact(es.auth.loginTitle), links: { sel: 'input[type="password"]', min: 1 } },
    { name: "страница «не найдено»", path: NOT_FOUND_PATH, status: 404, h1: exact(es.notFound.title), links: { sel: 'a[href="/es/courses"]', min: 1 } },
    // Правило 7.201: кабинет гостю отвечает ОДНИМ 307 на вход, а не
    // цепочкой и не 200 с пустотой. Проверяется запросом без браузера:
    // браузер редирект проглотил бы и число переходов не показал.
    { name: "кабинет гостю → один 307", path: "/es/profile", redirect: { status: 307, location: /\/es\/login\?redirectTo=/ } },
    { name: "/api/health", path: "/api/health", json: { contains: HEALTH_OK_TOKEN, status: 200 } },
    // Долг 171 (7.312): слово из партии своего банка отдаётся из банка
    // (перевод урока), а не из чужого MyMemory. Красное — партия выпала
    // из выката или порядок источников сломан.
    {
      name: "перевод слова из партии своего банка",
      path: `/api/dictionary/translate?word=${encodeURIComponent(WORD_BANK_PROBE)}`,
      json: { contains: WORD_BANK_PROBE_TOKEN, status: 200 },
    },
    // Долг 171 (7.314): слово второй партии — утверждённый владельцем перевод из банка.
    {
      name: "перевод слова из партии 2 своего банка",
      path: `/api/dictionary/translate?word=${encodeURIComponent(WORD_BANK_PROBE_2)}`,
      json: { contains: WORD_BANK_PROBE_2_TOKEN, status: 200 },
    },
    // Долг 171 (7.316): слово третьей партии — перевод с поправкой владельца из банка.
    {
      name: "перевод слова из партии 3 своего банка",
      path: `/api/dictionary/translate?word=${encodeURIComponent(WORD_BANK_PROBE_3)}`,
      json: { contains: WORD_BANK_PROBE_3_TOKEN, status: 200 },
    },
    // Долг 171 (7.323): форма «взять» из партии 4 — tomar / agarrar, не внешний переводчик.
    {
      name: "перевод слова из партии 4 своего банка («взяли»)",
      path: `/api/dictionary/translate?word=${encodeURIComponent(WORD_BANK_PROBE_4)}`,
      json: { contains: WORD_BANK_PROBE_4_TOKEN, status: 200 },
    },
    // Долг 171 (7.324): три слова партии 5 — утверждённый владельцем перевод из банка.
    ...WORD_BANK_PROBE_5.map((word, i) => ({
      name: `перевод слова из партии 5 своего банка («${word}»)`,
      path: `/api/dictionary/translate?word=${encodeURIComponent(word)}`,
      json: { contains: WORD_BANK_PROBE_5_TOKENS[i], status: 200 },
    })),
    ...WORD_BANK_PROBE_6.map((word, i) => ({
      name: `перевод слова из партии 6 своего банка («${word}»)`,
      path: `/api/dictionary/translate?word=${encodeURIComponent(word)}`,
      json: { contains: WORD_BANK_PROBE_6_TOKENS[i], status: 200 },
    })),
    ...WORD_BANK_PROBE_7.map((word, i) => ({
      name: `перевод слова из партии 7 своего банка («${word}»)`,
      path: `/api/dictionary/translate?word=${encodeURIComponent(word)}`,
      json: { contains: WORD_BANK_PROBE_7_TOKENS[i], status: 200 },
    })),
    ...WORD_BANK_PROBE_8.map((word, i) => ({
      name: `перевод слова из партии 8 своего банка («${word}»)`,
      path: `/api/dictionary/translate?word=${encodeURIComponent(word)}`,
      json: { contains: WORD_BANK_PROBE_8_TOKENS[i], status: 200 },
    })),
    {
      name: "карточка «варежки» без «manoplas» (7.326)",
      path: `/api/dictionary/translate?word=${encodeURIComponent(VAREZHKI_PROBE)}`,
      json: { contains: VAREZHKI_PROBE_TOKEN, status: 200 },
    },
    {
      name: "карточка «митенки» — «guantes sin dedos» (7.327)",
      path: `/api/dictionary/translate?word=${encodeURIComponent(MITENKI_PROBE)}`,
      json: { contains: MITENKI_PROBE_TOKEN, status: 200 },
    },
  ];
}

/** Короткий список для движка iPhone (долг 238): имена — из `targets()`,
 *  поэтому признаки те же и берутся из того же словаря. */
export const WEBKIT_TARGET_PATHS = ["/es", "/ru", "/es/courses/a1/1", `/es/stories/${FREE_STORY_ID}`, NOT_FOUND_PATH];
export function webkitTargets() {
  const all = targets();
  const list = WEBKIT_TARGET_PATHS.map((p) => all.find((t) => t.path === p));
  if (list.some((t) => !t)) throw new Error("короткий список WebKit разошёлся с полным списком целей");
  return list;
}

/** Контекст браузера: у WebKit — телефон (iPhone 13), у Chromium — как было. */
function contextOptions(engine) {
  return engine === "webkit" ? { ...devices["iPhone 13"], locale: "es-ES" } : { locale: "es-ES" };
}

/** Одна цель, один заход. Возвращает список причин; пустой — цель жива. */
async function probe(context, base, target) {
  const url = `${base}${target.path}`;

  // Прод, который не отвечает вовсе (отказ соединения, DNS), — КРАСНАЯ
  // цель, а не падение прибора (7.282): до этой правки `fetch` бросал
  // исключение мимо всего прогона, отчёт не писался, и тревога «прод
  // упал» не заводилась ровно при самой полной аварии.
  if (target.redirect || target.json) {
    try {
      return await probeHttp(url, target);
    } catch (error) {
      return { why: [`не ответил: ${String(error.cause?.code ?? error.cause ?? error).slice(0, 160)}`], status: 0 };
    }
  }
  return probePage(context, url, target);
}

/** Цель без браузера: редирект или JSON. */
async function probeHttp(url, target) {
  if (target.redirect) {
    const res = await fetch(url, { redirect: "manual", headers: { "user-agent": SMOKE_USER_AGENT } });
    const why = [];
    if (res.status !== target.redirect.status) why.push(`ответ ${res.status}, ожидался ${target.redirect.status}`);
    const location = res.headers.get("location") ?? "";
    if (!target.redirect.location.test(location)) why.push(`уводит на «${location || "никуда"}»`);
    return { why, status: res.status };
  }

  if (target.json) {
    const res = await fetch(url, { headers: { "user-agent": SMOKE_USER_AGENT } });
    const text = await res.text();
    const why = [];
    if (res.status !== target.json.status) why.push(`ответ ${res.status}, ожидался ${target.json.status}`);
    if (!text.includes(target.json.contains)) why.push(`в ответе нет слова «${target.json.contains}»`);
    return { why, status: res.status };
  }
}

/** Цель в браузере. */
async function probePage(context, url, target) {
  const page = await context.newPage();
  // Необработанное исключение на странице — это и есть класс отказа,
  // который прошёл мимо всех тестов 29.08.2026. Считаются именно
  // `pageerror` (исключения, до которых никто не дотянулся), а не
  // `console.error`: чужие встраивания (YouTube) пишут в консоль своё, и
  // сторож, краснеющий от чужой строки, — это ложная тревога раз в день.
  const crashes = [];
  page.on("pageerror", (error) => crashes.push(String(error.message ?? error).slice(0, 200)));

  const why = [];
  let status = 0;
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
    status = response?.status() ?? 0;
    const expected = target.status ?? 200;
    if (status !== expected) why.push(`ответ ${status}, ожидался ${expected}`);
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});

    const seen = await page.evaluate(
      ({ sel, errors }) => ({
        h1: (document.querySelector("h1")?.textContent ?? "").trim(),
        found: sel ? document.querySelectorAll(sel).length : 0,
        onScreen: errors.filter((e) => (document.body?.innerText ?? "").includes(e)),
      }),
      { sel: target.links?.sel ?? null, errors: ERROR_ON_SCREEN },
    );

    if (target.h1 && !target.h1.test(seen.h1)) {
      why.push(`признака содержимого нет: h1 = «${seen.h1.slice(0, 60) || "пусто"}»`);
    }
    if (target.links && seen.found < target.links.min) {
      why.push(`«${target.links.sel}» найдено ${seen.found}, нужно ${target.links.min}`);
    }
    if (seen.onScreen.length) why.push(`на экране текст ошибки: ${seen.onScreen.join(", ")}`);
    if (crashes.length) why.push(`необработанная ошибка в консоли: ${crashes[0]}`);

    if (why.length) {
      mkdirSync(OUT_DIR, { recursive: true });
      const file = join(OUT_DIR, `${target.path.replace(/[^\w]+/g, "_") || "root"}.png`);
      await page.screenshot({ path: file, fullPage: false }).catch(() => {});
      why.push(`снимок: ${file}`);
    }
  } catch (error) {
    why.push(`не открылась: ${String(error).slice(0, 160)}`);
  } finally {
    await page.close().catch(() => {});
  }
  return { why, status };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Прогон по всем целям с ОДНОЙ повторной попыткой на упавшую. */
export async function run({ base, list, retryDelayMs, engine }) {
  const browser = await (engine === "webkit" ? webkit : chromium).launch();
  const context = await browser.newContext(contextOptions(engine));
  const startedAt = Date.now();
  const results = [];

  try {
    for (const target of list) {
      let attempt = await probe(context, base, target);
      let retried = false;
      if (attempt.why.length) {
        retried = true;
        await sleep(retryDelayMs);
        attempt = await probe(context, base, target);
      }
      results.push({ name: target.name, path: target.path, status: attempt.status, why: attempt.why, retried });
      const mark = attempt.why.length ? "КРАСНЫЙ" : "зелёный";
      console.log(`${mark.padEnd(8)} ${target.path.padEnd(42)} ${attempt.why.join("; ") || attempt.status}`);
    }
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  return {
    base,
    engine,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    checked: results.length,
    failures: results.filter((r) => r.why.length),
    results,
  };
}

/** ПОЗИТИВНЫЙ КОНТРОЛЬ. Тот же детектор натравливается на заведомо
 *  сломанную цель — местный сервер, отдающий по одной подсадке на дефект.
 *  Прогон обязан покраснеть на каждой и НЕ покраснеть на исправной
 *  странице (отрицательный контроль). Сети наружу не нужно, настоящий
 *  прод не трогается, тревога не поднимается. */
async function plant() {
  console.log(`prod-smoke --plant — сухой прогон против заведомо сломанной цели, движок ${ENGINE}`);

  const pages = {
    // Отрицательный контроль: всё на месте.
    "/ok": { status: 200, body: `<h1>Ровно тот заголовок</h1><a href="/ok/a">1</a><a href="/ok/b">2</a><a href="/ok/c">3</a>` },
    "/status-500": { status: 500, body: `<h1>Ровно тот заголовок</h1><a href="/ok/a">1</a><a href="/ok/b">2</a><a href="/ok/c">3</a>` },
    "/no-marker": { status: 200, body: `<h1>Совсем другой заголовок</h1><a href="/ok/a">1</a><a href="/ok/b">2</a><a href="/ok/c">3</a>` },
    "/empty": { status: 200, body: `<h1>Ровно тот заголовок</h1>` },
    // Класс инцидента №1: HTTP 200, корректный HTML и текст границы ошибок.
    "/boundary": { status: 200, body: `<h1>Ровно тот заголовок</h1><a href="/ok/a">1</a><a href="/ok/b">2</a><a href="/ok/c">3</a><p>Algo salió mal · Что-то пошло не так</p>` },
    "/crash": { status: 200, body: `<h1>Ровно тот заголовок</h1><a href="/ok/a">1</a><a href="/ok/b">2</a><a href="/ok/c">3</a><script>setTimeout(()=>{throw new Error("подсаженное падение")},0)</script>` },
    // Кабинет, который перестал уводить гостя на вход.
    "/profile-200": { status: 200, body: "<h1>Кабинет</h1>" },
    "/profile-307": { status: 307, location: "/es/login?redirectTo=%2Fes%2Fprofile", body: "" },
    "/health-ok": { status: 200, body: JSON.stringify({ status: HEALTH_OK_TOKEN, ok: true }) },
    "/health-503": { status: 503, body: JSON.stringify({ status: "RF-DOWN", ok: false, reason: "db_unreachable" }) },
    // «Не найдено» (7.293, долг 238): исправная — 404 со своим заголовком;
    // «мягкий 404» — тот же текст при 200; и 404 с границей ошибок.
    "/nf-ok": { status: 404, body: `<h1>Página no encontrada</h1><a href="/es/courses">x</a>` },
    "/nf-soft": { status: 200, body: `<h1>Página no encontrada</h1><a href="/es/courses">x</a>` },
    "/nf-boundary": { status: 404, body: `<h1>Página no encontrada</h1><a href="/es/courses">x</a><p>Algo salió mal</p>` },
  };

  const server = createServer((req, res) => {
    const page = pages[req.url.split("?")[0]];
    if (!page) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end("<h1>нет такой</h1>");
      return;
    }
    const headers = { "content-type": "text/html; charset=utf-8" };
    if (page.location) headers.location = page.location;
    res.writeHead(page.status, headers);
    res.end(page.body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Заведомо закрытый порт: заняли, узнали номер, отпустили.
  const closed = createServer();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const closedBase = `http://127.0.0.1:${closed.address().port}`;
  await new Promise((r) => closed.close(r));

  const H1 = /Ровно тот заголовок/i;
  const LINKS = { sel: "a[href]", min: 3 };
  const cases = [
    { title: "ИСПРАВНАЯ страница (отрицательный контроль)", expectRed: false, target: { name: "ok", path: "/ok", h1: H1, links: LINKS } },
    { title: "ответ не 200", expectRed: true, target: { name: "500", path: "/status-500", h1: H1, links: LINKS } },
    { title: "признака содержимого нет (чужой заголовок)", expectRed: true, target: { name: "no-marker", path: "/no-marker", h1: H1, links: LINKS } },
    { title: "содержимого меньше обещанного", expectRed: true, target: { name: "empty", path: "/empty", h1: H1, links: LINKS } },
    { title: "HTTP 200 и текст границы ошибок на экране (класс инцидента №1)", expectRed: true, target: { name: "boundary", path: "/boundary", h1: H1, links: LINKS } },
    { title: "необработанная ошибка в консоли", expectRed: true, target: { name: "crash", path: "/crash", h1: H1, links: LINKS } },
    { title: "кабинет перестал уводить гостя на вход", expectRed: true, target: { name: "profile", path: "/profile-200", redirect: { status: 307, location: /\/es\/login\?redirectTo=/ } } },
    { title: "кабинет уводит на вход (отрицательный контроль)", expectRed: false, target: { name: "profile", path: "/profile-307", redirect: { status: 307, location: /\/es\/login\?redirectTo=/ } } },
    { title: "/api/health отдаёт 503", expectRed: true, target: { name: "health", path: "/health-503", json: { contains: HEALTH_OK_TOKEN, status: 200 } } },
    { title: "/api/health отдаёт живое слово (отрицательный контроль)", expectRed: false, target: { name: "health", path: "/health-ok", json: { contains: HEALTH_OK_TOKEN, status: 200 } } },
    // Прод не отвечает вовсе (7.282): цель обязана покраснеть, а прибор —
    // НЕ упасть исключением мимо отчёта.
    { title: "/api/health: соединение отклонено", expectRed: true, base: closedBase, target: { name: "health", path: "/api/health", json: { contains: HEALTH_OK_TOKEN, status: 200 } } },
    { title: "кабинет: соединение отклонено", expectRed: true, base: closedBase, target: { name: "profile", path: "/es/profile", redirect: { status: 307, location: /\/es\/login\?redirectTo=/ } } },
    { title: "«не найдено»: 404 со своим заголовком (отрицательный контроль)", expectRed: false, target: { name: "nf", path: "/nf-ok", status: 404, h1: /Página no encontrada/i, links: { sel: 'a[href="/es/courses"]', min: 1 } } },
    { title: "«не найдено» отвечает 200 (мягкий 404)", expectRed: true, target: { name: "nf", path: "/nf-soft", status: 404, h1: /Página no encontrada/i, links: { sel: 'a[href="/es/courses"]', min: 1 } } },
    { title: "«не найдено» с границей ошибок на экране", expectRed: true, target: { name: "nf", path: "/nf-boundary", status: 404, h1: /Página no encontrada/i, links: { sel: 'a[href="/es/courses"]', min: 1 } } },
  ];

  let caught = 0;
  const wrong = [];
  const browser = await (ENGINE === "webkit" ? webkit : chromium).launch();
  const context = await browser.newContext(contextOptions(ENGINE));
  try {
    for (const c of cases) {
      const { why } = await probe(context, c.base ?? base, c.target);
      const red = why.length > 0;
      const ok = red === c.expectRed;
      if (ok) caught += 1;
      else wrong.push(c.title);
      console.log(`  ${ok ? "ЛОВИТСЯ" : "ПРОПУЩЕНО"}  ${c.title}${red ? ` — ${why[0]}` : ""}`);
    }
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    server.close();
  }

  // Второй контроль — не про детектор, а про СПИСОК: признаки обязаны
  // приходить из словаря интерфейса, а не быть вписаны сюда руками.
  const es = dictionary("es");
  const ru = dictionary("ru");
  const list = targets();
  // Сличается ИСХОДНИК регулярного выражения со строкой словаря, а не
  // «подходит ли она под него»: `/\S/` подходит под любую строку и дал бы
  // 8 из 6 на пустом месте — ровно так первая редакция этого контроля и
  // соврала.
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fromDictionary = [es.home.heroTitle, ru.home.heroTitle, es.courses.pageTitle, es.vocabulary.pageTitle, es.stories.pageTitle, es.nav.wordGames, es.auth.loginTitle, es.notFound.title]
    .filter((s) => list.some((t) => t.h1 && t.h1.source === escape(s)));
  console.log(`\n  целей в списке: ${list.length}; признаков, взятых ДОСЛОВНО из словаря интерфейса: ${fromDictionary.length} из 8`);
  // Короткий список WebKit — подмножество полного: те же признаки.
  const short = webkitTargets();
  console.log(`  короткий список WebKit: ${short.length} целей (${short.map((t) => t.path).join(", ")})`);

  console.log(`\nподсадок ${cases.filter((c) => c.expectRed).length} + отрицательных контролей ${cases.filter((c) => !c.expectRed).length}; сошлось ${caught} из ${cases.length}`);
  if (wrong.length) {
    console.error("НЕ СОШЛОСЬ: " + wrong.join("; "));
    process.exit(1);
  }
  if (fromDictionary.length < 8) {
    console.error(`признаки перестали браться из словаря интерфейса: ${fromDictionary.length} из 8`);
    process.exit(1);
  }
  console.log("контроль пройден");
}

async function main() {
  if (argv.includes("--plant")) return plant();

  if (LIST !== "full" && LIST !== "webkit") throw new Error(`--list=${LIST}: бывает full или webkit`);
  const list = LIST === "webkit" ? webkitTargets() : targets();
  console.log(`prod-smoke: ${list.length} целей против ${BASE}, движок ${ENGINE}, повтор через ${RETRY_DELAY_MS} мс\n`);
  const report = await run({ base: BASE, list, retryDelayMs: RETRY_DELAY_MS, engine: ENGINE });

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, "smoke-result.json"), JSON.stringify(report, null, 2));

  const lines = report.failures.map((f) => `- **${f.name}** (\`${f.path}\`) — ${f.why.join("; ")}`);
  writeFileSync(
    join(OUT_DIR, "summary.md"),
    report.failures.length
      ? `Проверено ${report.checked}, упало ${report.failures.length}:\n\n${lines.join("\n")}\n`
      : `Проверено ${report.checked}, упавших нет.\n`,
  );

  console.log(`\nпроверено ${report.checked}, упало ${report.failures.length}, время ${(report.durationMs / 1000).toFixed(1)} с`);
  if (report.failures.length) process.exit(1);
}

if (IS_ENTRY_POINT) {
  await main();
}
