import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { closeTopBackLayer, openBackLayerCount } from "@/lib/back-layers";
import StoryText, { type StoryTextDict } from "./StoryText";
import type { StoryAudioSegment } from "@/lib/stories";

/**
 * «НАЗАД» ANDROID ПРИ ОТКРЫТОЙ КАРТОЧКЕ СЛОВА — решение владельца
 * 27.12.2026, заход 7.333 (наблюдение 7.331: «назад» уводил с рассказа,
 * карточка не стояла на учёте `useBackLayer`).
 *
 * Обработчик кнопки (`NativeBackButtonHandler`) зовёт `closeTopBackLayer()`;
 * здесь он зовётся напрямую — так же, как его зовёт сам обработчик. Его
 * собственное поведение (слой → история → выход) держит
 * `NativeBackButtonHandler.test.tsx`; перепись — `check:native-back`.
 */

const dict: StoryTextDict = {
  translationLoading: "…",
  translationError: "!",
  translationOffline: "!",
  translationSlow: "slow",
  translationTimeout: "timeout",
  translationRetry: "retry",
  wordListenLabel: "Escuchar palabra",
  wordStressDependsOnMeaning: "El acento depende del sentido",
  closeLabel: "Cerrar",
  playLabel: "Escuchar el texto",
  pauseLabel: "Pausar lectura",
  skipBackLabel: "Retroceder 15 segundos",
  skipForwardLabel: "Avanzar 15 segundos",
  seekLabel: "Ir a la frase",
  completedBadge: "Leído",
};

const paragraphs = ["Мария три года работала репетитором. Собака бежала впереди меня."];

const segments: StoryAudioSegment[] = [
  { paragraphIndex: 0, sentenceIndex: 0, url: "https://blob.example/0-0.mp3", durationSeconds: 9 },
  { paragraphIndex: 0, sentenceIndex: 1, url: "https://blob.example/0-1.mp3", durationSeconds: 4 },
];

/** Прибор: кто из дорожек сейчас играет, и сколько их было одновременно. */
let playingNow: Set<HTMLMediaElement>;
let maxConcurrent: number;
let storyPauses: number;
let storyPlays: number;

const isStoryTrack = (el: HTMLMediaElement) => el.src.includes("blob.example/0-");

beforeEach(() => {
  playingNow = new Set();
  maxConcurrent = 0;
  storyPauses = 0;
  storyPlays = 0;
  vi.spyOn(window.HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    playingNow.add(this);
    maxConcurrent = Math.max(maxConcurrent, playingNow.size);
    if (isStoryTrack(this)) storyPlays++;
    return Promise.resolve();
  });
  vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    playingNow.delete(this);
    if (isStoryTrack(this)) storyPauses++;
  });
  // `paused` в jsdom не следует за нашими заглушками — подставляем сами,
  // иначе SpeakButton посчитает уже играющий клип паузой.
  Object.defineProperty(window.HTMLMediaElement.prototype, "paused", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return !playingNow.has(this);
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) =>
      String(url).startsWith("/api/word-audio")
        ? new Response(JSON.stringify({ audioUrl: "https://blob.example/word.mp3" }), { status: 200 })
        : new Response(JSON.stringify({ translation: "año" }), { status: 200 }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function draw() {
  return render(
    <StoryText
      storyId="story-1"
      audioStoryId="story-1"
      title="Репка"
      author="Народная сказка"
      paragraphs={paragraphs}
      audioSegments={segments}
      fullAudioUrl={null}
      sentenceOffsets={null}
      dict={dict}
    />,
  );
}

describe("StoryText: «назад» закрывает карточку слова (7.333)", () => {
  const tapWord = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('button[data-word="года"]')!.click();
  const back = () => {
    let handled = false;
    act(() => {
      handled = closeTopBackLayer();
    });
    return handled;
  };

  it("негативный контроль: карточки нет — «назад» не перехвачен, идёт по истории", () => {
    draw();
    expect(openBackLayerCount()).toBe(0);
    expect(back()).toBe(false);
  });

  it("открытая карточка стоит на учёте; «назад» закрывает только её, следующее — уже не перехвачено", async () => {
    const { container } = draw();
    tapWord(container);
    await vi.waitFor(() => expect(screen.getByTestId("translation-popover")).toBeTruthy());
    expect(openBackLayerCount()).toBe(1);
    expect(back()).toBe(true);
    expect(screen.queryByTestId("translation-popover")).toBeNull();
    expect(openBackLayerCount()).toBe(0);
    // Быстрое двойное «назад»: второе нажатие уходит в историю, как обычно.
    expect(back()).toBe(false);
  });

  it("карточка открыта дважды подряд — оба раза «назад» закрывает её", async () => {
    const { container } = draw();
    for (let round = 0; round < 2; round++) {
      tapWord(container);
      await vi.waitFor(() => expect(screen.getByTestId("translation-popover")).toBeTruthy());
      expect(openBackLayerCount()).toBe(1);
      expect(back()).toBe(true);
      expect(screen.queryByTestId("translation-popover")).toBeNull();
    }
    expect(openBackLayerCount()).toBe(0);
  });

  it("крестик снимает карточку с учёта — «назад» после него не съедается", async () => {
    const { container } = draw();
    tapWord(container);
    await vi.waitFor(() => expect(screen.getByTestId("translation-popover")).toBeTruthy());
    screen.getByLabelText(dict.closeLabel).click();
    await vi.waitFor(() => expect(openBackLayerCount()).toBe(0));
    expect(back()).toBe(false);
  });

  it("озвучка — как при крестике: рассказ играл, тап по слову, «назад» — рассказ продолжился", async () => {
    const { container } = draw();
    screen.getByLabelText(dict.playLabel).click();
    await vi.waitFor(() => expect(playingNow.size).toBe(1));
    const playsBefore = storyPlays;
    tapWord(container);
    await vi.waitFor(() => expect(screen.getByTestId("translation-popover")).toBeTruthy());
    expect(playingNow.size).toBe(0);
    expect(back()).toBe(true);
    await vi.waitFor(() => expect(storyPlays).toBeGreaterThan(playsBefore));
    expect(maxConcurrent).toBe(1);
  });

  it("озвучка — как при крестике: рассказ НЕ играл — «назад» его не запускает", async () => {
    const { container } = draw();
    tapWord(container);
    await vi.waitFor(() => expect(screen.getByTestId("translation-popover")).toBeTruthy());
    expect(back()).toBe(true);
    expect(storyPlays).toBe(0);
    expect(playingNow.size).toBe(0);
  });
});
