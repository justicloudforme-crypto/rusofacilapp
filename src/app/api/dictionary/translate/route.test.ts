import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * ДВА РАЗНЫХ СЛУЧАЯ, и каждый доказывается ЧИСЛОМ ЗАПРОСОВ НАРУЖУ, а не
 * формой ответа (долг 169, заход 7.188):
 *
 *   • слово ИЗ банка обязано отвечать без единого запроса наружу
 *     (`fetch` не зван ни разу);
 *   • слова НЕ из банка обязано уходить наружу (`fetch` зван ровно раз).
 *
 * И третий, долг 168: отказ чужого сервиса приходит с HTTP 200 и строкой,
 * похожей на перевод, — ученик не имеет права увидеть эту строку.
 */
const flashcardFindMany = vi.fn();
const glossaryFindMany = vi.fn();
const idiomFindMany = vi.fn();

vi.mock("@/lib/db", () => ({
  db: {
    flashcardCard: { findMany: (...args: unknown[]) => flashcardFindMany(...args) },
    glossaryTerm: { findMany: (...args: unknown[]) => glossaryFindMany(...args) },
    idiom: { findMany: (...args: unknown[]) => idiomFindMany(...args) },
  },
}));
vi.mock("server-only", () => ({}));

const { GET } = await import("./route");

function fakeRequest(word: string): NextRequest {
  return { nextUrl: new URL(`https://rusofacilapp.com/api/dictionary/translate?word=${encodeURIComponent(word)}`) } as NextRequest;
}

/** Ответ MyMemory, пойманный на настоящем обработчике 13.09.2026. */
const QUOTA_REFUSAL_BODY = {
  responseData: {
    translatedText:
      "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 09 HOURS 12 MINUTES 00 SECONDS VISIT HTTPS://MYMEMORY.TRANSLATED.NET/DOC/USAGELIMITS.PHP TO TRANSLATE MORE",
  },
  quotaFinished: true,
  responseStatus: 403,
  matches: [],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  flashcardFindMany.mockResolvedValue([]);
  glossaryFindMany.mockResolvedValue([]);
  idiomFindMany.mockResolvedValue([]);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

describe("GET /api/dictionary/translate — свой банк перед чужим сервисом (долг 169)", () => {
  it("СЛОВО ИЗ БАНКА: наружу НЕ УХОДИТ НИ ОДНОГО ЗАПРОСА", async () => {
    flashcardFindMany.mockResolvedValue([{ russian: "Бабушка", translationEs: "abuela" }]);

    const res = await GET(fakeRequest("бабушка"));
    const body = await res.json();

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(res.status).toBe(200);
    expect(body.translation).toBe("abuela");
    expect(body.source).toBe("flashcard");
  });

  it("слово из банка отвечается и когда в тексте оно с ударением и с заглавной", async () => {
    flashcardFindMany.mockResolvedValue([{ russian: "бабушка", translationEs: "abuela" }]);
    const res = await GET(fakeRequest("Ба́бушка"));
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect((await res.json()).translation).toBe("abuela");
  });

  it("СЛОВО НЕ ИЗ БАНКА: наружу уходит ровно ОДИН запрос, и это MyMemory", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ responseStatus: 200, matches: [{ translation: "corría", match: 1 }] }),
    });

    const res = await GET(fakeRequest("бежала"));
    const body = await res.json();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.mymemory.translated.net");
    expect(body.translation).toBe("corría");
    expect(body.source).toBe("mymemory");
  });

  it("успешный ответ несёт честный Cache-Control, а не max-age=0", async () => {
    flashcardFindMany.mockResolvedValue([{ russian: "бабушка", translationEs: "abuela" }]);
    const res = await GET(fakeRequest("бабушка"));
    const header = res.headers.get("Cache-Control") ?? "";
    expect(header).toContain("public");
    expect(header).toContain("max-age=86400");
    expect(header).toContain("s-maxage=");
    expect(header).not.toContain("max-age=0");
    expect(header).not.toContain("must-revalidate");
  });

  it("многословная карточка НЕ отвечает за отдельное слово", async () => {
    // «образ мышления» в банк ключом не попадает вовсе, поэтому слово
    // «образ» обязано уйти наружу, а не получить чужой перевод пары.
    flashcardFindMany.mockResolvedValue([{ russian: "образ мышления", translationEs: "forma de pensar" }]);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ responseStatus: 200, matches: [{ translation: "imagen", match: 1 }] }),
    });

    const body = await (await GET(fakeRequest("образ"))).json();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body.translation).toBe("imagen");
  });
});

// Слово-проба — вне своего банка: «навстречу» владелец отложил (7.316) и сторож
// партии 3 держит его вне всех партий. До 7.316 здесь было «старик» — оно
// вошло в партию 3 и теперь отвечает банком, не доходя до MyMemory.
describe("GET /api/dictionary/translate — отказ чужого сервиса не виден ученику (долг 168)", () => {
  it("ПОЗИТИВНЫЙ КОНТРОЛЬ: подсаженный «MYMEMORY WARNING…» опознан отказом", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => QUOTA_REFUSAL_BODY });

    const res = await GET(fakeRequest("навстречу"));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.translation).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/MYMEMORY|TRANSLATIONS FOR TODAY/i);
  });

  it("ОТРИЦАТЕЛЬНЫЙ КОНТРОЛЬ: настоящий перевод проходит", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ responseStatus: 200, quotaFinished: false, matches: [{ translation: "al encuentro", match: 1 }] }),
    });

    const res = await GET(fakeRequest("навстречу"));
    expect(res.status).toBe(200);
    expect((await res.json()).translation).toBe("al encuentro");
  });

  it("отказ не запирается в кэше: no-store", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => QUOTA_REFUSAL_BODY });
    const res = await GET(fakeRequest("навстречу"));
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("отказ чтения своего банка не роняет тап — слово уходит наружу", async () => {
    flashcardFindMany.mockRejectedValue(new Error("база не отвечает"));
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ responseStatus: 200, matches: [{ translation: "abuela", match: 1 }] }),
    });

    const res = await GET(fakeRequest("бабушка"));
    expect(res.status).toBe(200);
    expect((await res.json()).translation).toBe("abuela");
  });

  it("СЛОВО ИЗ ПАРТИИ БАНКА (долг 171): ответ из урока, 0 запросов наружу", async () => {
    const res = await GET(fakeRequest("Ему"));
    const body = await res.json();

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(res.status).toBe(200);
    expect(body).toEqual({ word: "Ему", translation: "a él", source: "lesson" });
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=");
  });

  it("слово из партии отвечается и при отказе чтения базы", async () => {
    flashcardFindMany.mockRejectedValue(new Error("база не отвечает"));
    const res = await GET(fakeRequest("хорошо"));

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(await res.json()).toMatchObject({ translation: "bien", source: "lesson" });
  });

  it("карточка в базе сильнее партии: если слово стало карточкой, отвечает карточка", async () => {
    flashcardFindMany.mockResolvedValue([{ russian: "ему", translationEs: "a él (dativo)" }]);
    const body = await (await GET(fakeRequest("ему"))).json();
    expect(body).toMatchObject({ translation: "a él (dativo)", source: "flashcard" });
  });
});

describe("GET /api/dictionary/translate — «coger» из MyMemory не доходит до ученика (7.320)", () => {
  // До 7.323 здесь стояли «взяла», «возьму», «возьми», «беру» — живые случаи 7.319.
  // С партии 4 (7.323) формы «брать / взять» отвечает свой банк, до MyMemory они не
  // доходят (тест ниже), поэтому фильтр проверяется на словах вне банка с тем же ответом.
  it.each([
    ["схватила", "cogió", "agarró"],
    ["поймаю", "Lo cojo.", "Lo agarro."],
    ["хватай", "Coge", "Agarra"],
    ["ловлю", "Lo cojo.", "Lo agarro."],
  ])("%s: MyMemory «%s» → ученик видит «%s»", async (word, upstream, shown) => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ responseStatus: 200, responseData: { translatedText: upstream }, matches: [{ translation: upstream, match: 1 }] }),
    });
    const res = await GET(fakeRequest(word));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.translation).toBe(shown);
    expect(body.source).toBe("mymemory");
  });

  it.each([
    ["взяла", "tomó, agarró (fem.)"],
    ["возьму", "tomaré, agarraré"],
    ["возьми", "toma, agarra (imperativo)"],
    ["беру", "tomo, agarro"],
    ["взяли", "tomaron, agarraron"],
  ])("%s (7.323): отвечает свой банк — «%s», MyMemory не спрашивается", async (word, shown) => {
    const body = await (await GET(fakeRequest(word))).json();
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(body).toMatchObject({ translation: shown, source: "lesson" });
  });

  it("recoger из MyMemory остаётся как есть", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ responseStatus: 200, responseData: { translatedText: "recoger" }, matches: [{ translation: "recoger", match: 1 }] }),
    });
    const body = await (await GET(fakeRequest("собрать"))).json();
    expect(body.translation).toBe("recoger");
  });
});
