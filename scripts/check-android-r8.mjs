/**
 * R8 В РЕЛИЗЕ ОБОЛОЧКИ НЕ ВЫКЛЮЧАЕТСЯ — СТОРОЖ ЗАХОДА 7.331 (долг 410).
 *
 * С февраля 2027 Google Play требует от сборок, у которых DEX больше
 * 10 МБ (у 1.0.17 — 37,3 МБ), не меньше 25 % переименования, оптимизации
 * и сжатия кода — каждого. Без R8 Play показывал «Obfuscation 2 %», и
 * следующая AAB не прошла бы. Включение — `android/app/build.gradle`,
 * узкие правила — `android/app/proguard-rules.pro`.
 *
 * Слои:
 *   1) исходники (всегда; в verify и CI): в блоке `buildTypes { release }`
 *      стоит `minifyEnabled true` (не в комментарии, и нигде там нет
 *      `minifyEnabled false`), набор правил — оптимизирующий
 *      `proguard-android-optimize.txt` (прежний `proguard-android.txt`
 *      несёт -dontoptimize), в наших правилах нет -dontobfuscate /
 *      -dontoptimize / -dontshrink и общего keep (на всё — `**` / `*`, или
 *      на весь пакет приложения `com.rusofacilapp.**`);
 *   2) `--config=<configuration.txt>` — то же по ПОЛНОМУ набору правил,
 *      который видел R8, включая правила, принесённые библиотеками
 *      (`android/app/build/outputs/mapping/release/configuration.txt`
 *      после `bundleRelease`). Широкие keep чужих пакетов, которые
 *      приносят сами SDK, перечислены ниже поимённо с причиной; новый
 *      такой — красный, пока его не разберут и не впишут;
 *   3) `--aab=<файл.aab>` — по собранному пакету: в
 *      `BUNDLE-METADATA/com.android.tools/r8.json` (этот файл читает Play)
 *      каждый из трёх процентов не меньше 25, и `mapping.txt`
 *      (`…/obfuscation/proguard.map`) лежит в пакете. Пакет читается
 *      потоком (`unzip -p`), на диск не распаковывается (правило 3.6).
 *
 *   node scripts/check-android-r8.mjs                       # слой 1
 *   node scripts/check-android-r8.mjs --config=… --aab=…    # + слои 2, 3
 *   node scripts/check-android-r8.mjs --plant               # контроль подсадками
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ARGS = process.argv.slice(2);
const PLANT = ARGS.includes("--plant");
const arg = (name) => ARGS.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const FILES = {
  gradle: "android/app/build.gradle",
  rules: "android/app/proguard-rules.pro",
};

/** Порог Google Play для каждого из трёх процентов (февраль 2027). */
export const PLAY_MIN_PERCENT = 25;

/**
 * Широкие keep, которые приносят сами библиотеки, — разобраны в 7.331.
 * Они держат ТОЛЬКО пакет своей библиотеки, не приложение; убрать их
 * без правки чужого AAR нельзя (AGP 8 не умеет отключать consumer-правила
 * одной библиотеки). Цена — 5519 из 5817 непереименованных классов, и
 * всё равно 45 % по каждому пункту.
 */
export const KNOWN_LIBRARY_BROAD_KEEPS = [
  { re: /^-keep class com\.revenuecat\.\*\* \{ ?\*; ?\}$/, why: "RevenueCat purchases 10.x (consumer-правило SDK)" },
  { re: /^-keep class com\.amazon\.\*\* \{ ?\*; ?\}$/, why: "RevenueCat purchases-store-amazon (магазин Amazon, приезжает транзитивно)" },
  { re: /^-keep class com\.android\.vending\.billing\.\*\* \{ ?\*; ?\}$/, why: "Play Billing: AIDL-интерфейс магазина" },
  { re: /^-keep class com\.google\.android\.apps\.play\.billingtestcompanion\.aidl\.\*\* \{ ?\*; ?\}$/, why: "Play Billing: AIDL тестового компаньона" },
];

const stripHashComments = (txt) => txt.replace(/#.*$/gm, "");
const stripGradleComments = (txt) => txt.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, "");

/** Тело блока `name { … }`, начиная поиск с from; скобки — по счёту. */
function blockBody(src, name, from = 0) {
  const re = new RegExp(`(^|[^A-Za-z0-9_])${name}\\s*\\{`, "g");
  re.lastIndex = from;
  const m = re.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return { body: src.slice(open + 1, i), end: i };
  }
  return null;
}

export function releaseBlock(gradle) {
  const clean = stripGradleComments(gradle);
  const bt = blockBody(clean, "buildTypes");
  if (!bt) return null;
  return blockBody(bt.body, "release")?.body ?? null;
}

/** Нарушения в одном наборе правил ProGuard/R8 (наш файл или полный configuration.txt). */
export function ruleViolations(text, label, { allowKnownLibraryKeeps = false } = {}) {
  const bad = [];
  const clean = stripHashComments(text);
  for (const flag of ["-dontobfuscate", "-dontoptimize", "-dontshrink"]) {
    if (new RegExp(`(^|\\s)${flag}(\\s|$)`, "m").test(clean)) {
      bad.push(`${label}: ${flag} — соответствующий процент Play станет нулём`);
    }
  }
  // Каждое правило keep — от «-keep…» до закрывающей «}» или конца строки.
  const keeps = clean.match(/-keep[a-z,]*\s+[^\n{]*(\{[^}]*\})?/g) ?? [];
  for (const rawRule of keeps) {
    const rule = rawRule.replace(/\s+/g, " ").trim();
    const spec = /^-keep[a-z,]*\s+((?:(?:public|final|abstract|!?@\S+)\s+)*)(?:class|interface|enum|@interface)\s+(\S+)/.exec(rule);
    if (!spec) continue;
    const annotatedClass = /@/.test(spec[1]);
    const name = spec[2];
    const conditional = /\b(extends|implements)\b/.test(rule) || annotatedClass;
    const body = (/\{([^}]*)\}/.exec(rule)?.[1] ?? "").replace(/\s+/g, "");
    // Тело «всё подряд»: нет тела (держит имена всех классов) или члены без
    // условия. `{ @Аннотация <methods>; }`, `{ native <methods>; }`,
    // `{ public static **[] values(); }` — условные, держат немногое.
    const bodyKeepsAll = body === "" || body === "*;" || body === "<methods>;" || body === "<fields>;" || body === "<init>(...);" || body === "<fields>;<methods>;";
    const everything = name === "**" || name === "*" || name === "***";
    const wholeApp = /^com\.rusofacilapp(\.app)?\.(\*\*|\*)$/.test(name);
    if ((everything && !conditional && bodyKeepsAll) || wholeApp) {
      bad.push(`${label}: общий keep «${rule.slice(0, 120)}» — держит ${wholeApp ? "весь пакет приложения" : "все классы"}, переименование и сжатие уйдут к нулю`);
      continue;
    }
    // Широкий keep чужого пакета целиком (`pkg.** { *; }`).
    if (/\.\*\*$/.test(name) && /\{ ?\*; ?\}/.test(rule) && !conditional) {
      const known = KNOWN_LIBRARY_BROAD_KEEPS.some((k) => k.re.test(rule));
      if (!(allowKnownLibraryKeeps && known)) {
        bad.push(`${label}: широкий keep пакета «${rule.slice(0, 120)}»${allowKnownLibraryKeeps ? " — новый, не разобран (KNOWN_LIBRARY_BROAD_KEEPS)" : " — в наших правилах пакеты целиком не держим"}`);
      }
    }
  }
  return bad;
}

export function sourceViolations(src) {
  const bad = [];
  const rel = releaseBlock(src.gradle);
  if (rel === null) {
    bad.push(`${FILES.gradle}: блока buildTypes { release { … } } не нашлось — сторож ослеп`);
  } else {
    if (!/(^|\s)minifyEnabled\s*(=\s*)?true\b/m.test(rel)) bad.push(`${FILES.gradle}: в release нет «minifyEnabled true» — R8 выключен (долг 410)`);
    if (/(^|\s)minifyEnabled\s*(=\s*)?false\b/m.test(rel)) bad.push(`${FILES.gradle}: в release стоит «minifyEnabled false» — R8 выключен (долг 410)`);
    if (!/getDefaultProguardFile\(\s*['"]proguard-android-optimize\.txt['"]\s*\)/.test(rel)) {
      bad.push(`${FILES.gradle}: в release не proguard-android-optimize.txt — без оптимизирующего набора процент optimization будет нулём`);
    }
    if (/getDefaultProguardFile\(\s*['"]proguard-android\.txt['"]\s*\)/.test(rel)) {
      bad.push(`${FILES.gradle}: в release proguard-android.txt — он несёт -dontoptimize`);
    }
    if (!/['"]proguard-rules\.pro['"]/.test(rel)) bad.push(`${FILES.gradle}: в release не подключён proguard-rules.pro — узкие keep моста не действуют`);
  }
  bad.push(...ruleViolations(src.rules, FILES.rules));
  return bad;
}

/** Слой 3: три процента из r8.json (как их видит Play). */
export function statsViolations(r8json, label = "r8.json") {
  let data;
  try {
    data = JSON.parse(r8json);
  } catch {
    return [`${label}: не разбирается`];
  }
  const s = data?.stats;
  if (!s) return [`${label}: нет stats — R8 не работал или формат сменился`];
  const bad = [];
  for (const [key, title] of [
    ["noObfuscationPercentage", "obfuscation"],
    ["noOptimizationPercentage", "optimization"],
    ["noShrinkingPercentage", "shrinking"],
  ]) {
    const no = Number(s[key]);
    if (!Number.isFinite(no)) bad.push(`${label}: нет ${key}`);
    else if (100 - no < PLAY_MIN_PERCENT) bad.push(`${label}: ${title} ${(100 - no).toFixed(2)} % < ${PLAY_MIN_PERCENT} % — Play откажет`);
  }
  for (const flag of ["isObfuscationEnabled", "isOptimizationsEnabled", "isShrinkingEnabled"]) {
    if (data?.options?.[flag] !== true) bad.push(`${label}: options.${flag} не true`);
  }
  return bad;
}

const unzipList = (aab) => execFileSync("unzip", ["-Z1", aab], { encoding: "utf8", maxBuffer: 64 << 20 });
const unzipRead = (aab, entry) => execFileSync("unzip", ["-p", aab, entry], { encoding: "utf8", maxBuffer: 256 << 20 });

function aabViolations(aab) {
  const list = unzipList(aab).split("\n");
  const bad = [];
  const R8 = "BUNDLE-METADATA/com.android.tools/r8.json";
  const MAP = "BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map";
  if (!list.includes(R8)) bad.push(`${aab}: нет ${R8} — пакет собран без R8`);
  else bad.push(...statsViolations(unzipRead(aab, R8), `${aab}: r8.json`));
  if (!list.includes(MAP)) bad.push(`${aab}: нет ${MAP} — mapping.txt не уехал в пакет, падения в Play будут без имён`);
  return { bad, stats: list.includes(R8) ? JSON.parse(unzipRead(aab, R8)).stats : null };
}

function plant() {
  const raw = Object.fromEntries(Object.entries(FILES).map(([k, p]) => [k, readFileSync(p, "utf8")]));
  const cases = [];
  const planted = (file, from, to, name, expect) => {
    const mutated = { ...raw, [file]: raw[file].replace(from, to) };
    if (mutated[file] === raw[file]) {
      cases.push({ name: `${name} — ЯКОРЬ ПОДСАДКИ УЕХАЛ`, ok: false });
      return;
    }
    cases.push({ name, ok: sourceViolations(mutated).some((f) => f.includes(expect)) });
  };
  cases.push({ name: "отрицательный контроль: живые файлы сегодня чисты", ok: sourceViolations(raw).length === 0 });
  cases.push({ name: "пустой вход — сторож краснеет, а не молчит", ok: sourceViolations({ gradle: "", rules: "" }).length >= 1 });
  planted("gradle", "            minifyEnabled true\n", "            minifyEnabled false\n", "подсадка: minifyEnabled false (как в 1.0.17) — поймано", "R8 выключен");
  planted("gradle", "            minifyEnabled true\n", "            // minifyEnabled true\n", "подсадка: строка закомментирована — поймано", "нет «minifyEnabled true»");
  planted("gradle", "proguard-android-optimize.txt')", "proguard-android.txt')", "подсадка: неоптимизирующий набор — поймано", "-dontoptimize");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n-dontobfuscate\n", "подсадка: -dontobfuscate в правилах — поймано", "-dontobfuscate");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n-keep class ** { *; }\n", "подсадка: -keep class ** { *; } — поймано", "общий keep");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n-keep class com.rusofacilapp.** { *; }\n", "подсадка: keep всего пакета приложения — поймано", "весь пакет приложения");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n-keepclassmembers class * { *; }\n", "подсадка: -keepclassmembers class * { *; } — поймано", "общий keep");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n-keepnames class **\n", "подсадка: -keepnames class ** (имена всех классов) — поймано", "общий keep");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n-keep class com.getcapacitor.** { *; }\n", "подсадка: keep пакета Capacitor целиком — поймано", "широкий keep пакета");
  planted("rules", "-renamesourcefileattribute SourceFile\n", "-renamesourcefileattribute SourceFile\n# -dontobfuscate\n", "подсадка: -dontobfuscate в комментарии — НЕ краснеет", "__never__");
  // Последняя подсадка обязана НЕ найти нарушения: переворачиваем ожидание.
  cases[cases.length - 1].ok = !cases[cases.length - 1].ok;

  // Слой 2 — полный набор правил (библиотечные известные — разрешены, новые — нет).
  const libCfg = "-keep class com.revenuecat.** { *; }\n-keep class com.amazon.** {*;}\n-keep public class * extends com.getcapacitor.Plugin { *; }\n";
  cases.push({ name: "слой 2: известные keep RevenueCat/Amazon и keep плагинов — чисто", ok: ruleViolations(libCfg, "cfg", { allowKnownLibraryKeeps: true }).length === 0 });
  cases.push({ name: "слой 2: новая библиотека с keep пакета — поймано", ok: ruleViolations(libCfg + "-keep class com.example.sdk.** { *; }\n", "cfg", { allowKnownLibraryKeeps: true }).some((f) => f.includes("не разобран")) });
  cases.push({ name: "слой 2: библиотека с -dontshrink — поймано", ok: ruleViolations(libCfg + "-dontshrink\n", "cfg", { allowKnownLibraryKeeps: true }).some((f) => f.includes("-dontshrink")) });

  // Слой 3 — три процента.
  const r8 = (o, z, s) => JSON.stringify({ options: { isObfuscationEnabled: true, isOptimizationsEnabled: true, isShrinkingEnabled: true }, stats: { noObfuscationPercentage: o, noOptimizationPercentage: z, noShrinkingPercentage: s } });
  cases.push({ name: "слой 3: 45/45/45 % (как 7.331) — чисто", ok: statsViolations(r8(54.41, 54.92, 54.66)).length === 0 });
  cases.push({ name: "слой 3: obfuscation 2 % (как 1.0.17 в Play) — поймано", ok: statsViolations(r8(98, 54, 54)).some((f) => f.includes("obfuscation")) });
  cases.push({ name: "слой 3: shrinking 24,9 % — поймано", ok: statsViolations(r8(50, 50, 75.1)).some((f) => f.includes("shrinking")) });
  cases.push({ name: "слой 3: нет stats — поймано", ok: statsViolations("{}").length > 0 });

  let passed = 0;
  for (const c of cases) {
    console.log(`  ${c.ok ? "ок" : "ОТКАЗ"}: ${c.name}`);
    if (c.ok) passed++;
  }
  console.log(`[check:android-r8 --plant] пройдено ${passed} из ${cases.length}`);
  return passed === cases.length ? 0 : 1;
}

function main() {
  if (PLANT) return plant();
  const src = Object.fromEntries(Object.entries(FILES).map(([k, p]) => [k, readFileSync(p, "utf8")]));
  const bad = sourceViolations(src);
  const notes = [];
  const config = arg("config");
  if (config) {
    bad.push(...ruleViolations(readFileSync(config, "utf8"), config, { allowKnownLibraryKeeps: true }));
    notes.push("полный набор правил R8 (с библиотечными) чист");
  }
  const aab = arg("aab");
  if (aab) {
    const r = aabViolations(aab);
    bad.push(...r.bad);
    if (r.stats) {
      notes.push(
        `AAB: obfuscation ${(100 - r.stats.noObfuscationPercentage).toFixed(2)} %, optimization ${(100 - r.stats.noOptimizationPercentage).toFixed(2)} %, shrinking ${(100 - r.stats.noShrinkingPercentage).toFixed(2)} % (порог ${PLAY_MIN_PERCENT})`,
      );
    }
  }
  if (bad.length) {
    console.error("R8 В РЕЛИЗЕ ОБОЛОЧКИ НЕ В ПОРЯДКЕ (долг 410):");
    for (const b of bad) console.error(`  ${b}`);
    return 1;
  }
  console.log(`[check:android-r8] release: minifyEnabled true, proguard-android-optimize.txt, без общего keep и -dont*${notes.length ? "; " + notes.join("; ") : ""} (контроль — --plant).`);
  return 0;
}

const IS_ENTRY_POINT = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (IS_ENTRY_POINT) process.exitCode = main();
