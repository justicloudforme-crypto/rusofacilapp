/**
 * ПРИЗНАК «ПРИЛОЖЕНИЕ УЖЕ ОТКРЫВАЛОСЬ» СТАВИТ ТОЛЬКО НАСТОЯЩАЯ СТРАНИЦА САЙТА — ЗАХОД 7.332, ДОЛГ 411.
 *
 * ЗАМЕР 27.12.2026 на эмуляторе (релиз с R8, телефон en-US): удалить
 * приложение → выключить сеть → поставить → запустить. Через 3 с вместо
 * нативного экрана первого запуска — каркас без сети «Guardado: 0» с пятью
 * вкладками, за которыми пусто. Причина: когда главный кадр не загрузился,
 * Chromium рисует свою страницу ошибки ПО АДРЕСУ САЙТА; её события
 * `onPageCommitVisible`/`onPageLoaded` доходили до `noteScreenShown`, и тот
 * сразу звал `rememberSiteLoaded` → `everLoadedSite=true`.
 *
 * ПРАВИЛА (по тексту — Java на машине сборки не исполняется, долг 176):
 *   1. `noteScreenShown` не зовёт `rememberSiteLoaded` напрямую;
 *   2. `rememberSiteLoaded(` зовётся ровно в одном месте — в обратном вызове
 *      `evaluateJavascript(REAL_SITE_PAGE_JS, …)`, и только если ответ "true";
 *   3. `REAL_SITE_PAGE_JS` спрашивает `self.__next_f` (поток Next.js App Router);
 *   4. `PREF_EVER_LOADED` записывается только внутри `rememberSiteLoaded`;
 *   5. ни каркас (`public/offline.html` и копия), ни `error.html` не содержат
 *      `__next_f` — иначе каркас сам себя признал бы страницей сайта.
 *
 * Положительный контроль — НАСТОЯЩИЙ файл до правки
 * (`scripts/fixtures/before-7332/main-activity.before-7332.txt`) и подсадки.
 *
 *   node scripts/check-shell-ever-loaded.mjs
 *   node scripts/check-shell-ever-loaded.mjs --plant
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ACTIVITY = "android/app/src/main/java/com/rusofacilapp/app/MainActivity.java";
const SHELL = "public/offline.html";
const SHELL_COPY = "capacitor-shell/offline.html";
const ERROR_SCREEN = "capacitor-shell/error.html";
const BEFORE = "scripts/fixtures/before-7332/main-activity.before-7332.txt";

/** Тело метода по имени: от `{` после сигнатуры до парной `}`. */
export function methodBody(java, name) {
  const at = java.search(new RegExp(`(?:private|public|protected)[^;{(]*\\b${name}\\s*\\(`));
  if (at < 0) return null;
  const open = java.indexOf("{", at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < java.length; i++) {
    if (java[i] === "{") depth++;
    else if (java[i] === "}") {
      depth--;
      if (depth === 0) return java.slice(open, i + 1);
    }
  }
  return null;
}

/** Код без комментариев: в пояснениях имена методов процитированы намеренно. */
function stripJavaComments(java) {
  return java.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"])\/\/.*$/gm, "$1");
}

export function judge(sources) {
  const bad = [];
  const java = stripJavaComments(sources[ACTIVITY] ?? "");
  if (!java.trim()) return [`${ACTIVITY}: файла нет`];

  const note = methodBody(java, "noteScreenShown");
  if (!note) bad.push(`${ACTIVITY}: метода noteScreenShown нет — правило не к чему приложить`);
  else if (/\brememberSiteLoaded\s*\(/.test(note)) {
    bad.push(
      `${ACTIVITY}: noteScreenShown сам зовёт rememberSiteLoaded — страница ошибки Chromium по адресу сайта снова поставит everLoadedSite (долг 411)`,
    );
  }

  const calls = [...java.matchAll(/\brememberSiteLoaded\s*\(/g)].length - 1; // минус объявление
  if (calls !== 1) {
    bad.push(`${ACTIVITY}: rememberSiteLoaded зовётся в ${calls} местах, а не в одном (обратный вызов проверки страницы)`);
  }
  const confirm = methodBody(java, "confirmRealSitePage");
  if (!confirm) {
    bad.push(`${ACTIVITY}: метода confirmRealSitePage нет — признак ставится без проверки документа`);
  } else {
    if (!/evaluateJavascript\(\s*REAL_SITE_PAGE_JS/.test(confirm)) {
      bad.push(`${ACTIVITY}: confirmRealSitePage не спрашивает документ через evaluateJavascript(REAL_SITE_PAGE_JS, …)`);
    }
    if (!/"true"\.equals\(value\)[\s\S]*rememberSiteLoaded\s*\(/.test(confirm)) {
      bad.push(`${ACTIVITY}: в confirmRealSitePage rememberSiteLoaded зовётся не только при ответе "true"`);
    }
  }
  const constant = /REAL_SITE_PAGE_JS\s*=\s*((?:\s*"(?:[^"\\]|\\.)*"\s*\+?)+);/.exec(java)?.[1] ?? "";
  if (!/__next_f/.test(constant)) {
    bad.push(`${ACTIVITY}: REAL_SITE_PAGE_JS не спрашивает self.__next_f — признак страницы сайта не тот`);
  }

  const writes = [...java.matchAll(/putBoolean\(\s*PREF_EVER_LOADED/g)].length;
  const remember = methodBody(java, "rememberSiteLoaded") ?? "";
  const inside = [...remember.matchAll(/putBoolean\(\s*PREF_EVER_LOADED/g)].length;
  if (writes !== 1 || inside !== 1) {
    bad.push(`${ACTIVITY}: PREF_EVER_LOADED записывается ${writes} раз, внутри rememberSiteLoaded — ${inside}; должно быть 1 и 1`);
  }

  for (const file of [SHELL, SHELL_COPY, ERROR_SCREEN]) {
    if (/__next_f/.test(sources[file] ?? "")) {
      bad.push(`${file}: содержит __next_f — каркас или экран ошибки оболочка примет за страницу сайта`);
    }
  }
  return bad;
}

const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};

function main() {
  const sources = Object.fromEntries([ACTIVITY, SHELL, SHELL_COPY, ERROR_SCREEN].map((p) => [p, read(p)]));
  if (process.argv.includes("--plant")) {
    let ok = judge(sources).length === 0;
    console.log(`  ${ok ? "чисто" : "ГРЯЗНО"} — отрицательный контроль: живые файлы`);
    const plants = [
      ["НАСТОЯЩИЙ MainActivity до правки 7.332 (замер долга 411)", { [ACTIVITY]: read(BEFORE) }],
      [
        "noteScreenShown снова зовёт rememberSiteLoaded(url) напрямую",
        { [ACTIVITY]: sources[ACTIVITY].replace("        confirmRealSitePage(url);\n    }", "        rememberSiteLoaded(url);\n    }") },
      ],
      [
        "проверка документа без __next_f",
        { [ACTIVITY]: sources[ACTIVITY].replace("return !!(self.__next_f&&self.__next_f.push)", "return !!document.body") },
      ],
      [
        "признак ставится при любом ответе проверки",
        { [ACTIVITY]: sources[ACTIVITY].replace('if ("true".equals(value)) {', "if (value != null) {") },
      ],
      [
        "второе место записи PREF_EVER_LOADED",
        {
          [ACTIVITY]: sources[ACTIVITY].replace(
            "        siteEverLoaded = getSharedPreferences(PREFS, Context.MODE_PRIVATE)\n            .getBoolean(PREF_EVER_LOADED, false);",
            "        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PREF_EVER_LOADED, true).apply();\n        siteEverLoaded = getSharedPreferences(PREFS, Context.MODE_PRIVATE)\n            .getBoolean(PREF_EVER_LOADED, false);",
          ),
        },
      ],
      ["каркас содержит __next_f", { [SHELL_COPY]: sources[SHELL_COPY].replace("</body>", "<script>self.__next_f=[]</script></body>") }],
    ];
    let caught = 0;
    for (const [name, patch] of plants) {
      const key = Object.keys(patch)[0];
      if (!patch[key] || patch[key] === sources[key]) {
        console.log(`  ПОДСАДКА НЕ СРАБОТАЛА (текст не изменился) — ${name}`);
        continue;
      }
      const found = judge({ ...sources, ...patch });
      if (found.length) caught++;
      console.log(`  ${found.length ? "поймано" : "ПРОПУЩЕНО"} — ${name}${found.length ? ` (${found[0].slice(0, 120)})` : ""}`);
    }
    ok &&= caught === plants.length;
    console.log(
      ok
        ? `check:shell-ever-loaded --plant — ${caught} из ${plants.length} подсадок, 1 из 1 отрицательный контроль`
        : `check:shell-ever-loaded --plant — FAILED (${caught} из ${plants.length})`,
    );
    return ok ? 0 : 1;
  }
  const problems = judge(sources);
  if (problems.length) {
    console.error("ПРИЗНАК «ПРИЛОЖЕНИЕ УЖЕ ОТКРЫВАЛОСЬ» (долг 411):");
    for (const p of problems) console.error(`  ${p}`);
    return 1;
  }
  console.log(
    "check:shell-ever-loaded — everLoadedSite ставится только после проверки документа на self.__next_f, " +
      "страница ошибки Chromium, каркас и error.html его не ставят. Контроль — --plant.",
  );
  return 0;
}

const IS_ENTRY_POINT = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (IS_ENTRY_POINT) process.exitCode = main();
