"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import SpeakButton from "@/components/lesson/SpeakButton";
import StoryAudioPlayer, { READ_ALOUD_RATES } from "@/components/stories/StoryAudioPlayer";
import { getStoryProgress, saveStoryProgress, syncStoryProgress } from "@/lib/reading-progress";
import { skipTarget } from "@/lib/story-skip";
import { measurePinnedLayers, placeInFreeBand } from "@/lib/pinned-layers";
import { buildStoryQueue, type StoryAudioSegment } from "@/lib/stories";
import { isHomograph } from "@/lib/story-word-pick";
import { askWordAudio, preloadWordClip, wordAudioKey } from "@/lib/word-audio-answers";
import { cacheTranslation, cacheTranslations, readCachedTranslation, unknownWords } from "@/lib/translation-store";
import { replaceCoger } from "@/lib/no-coger-filter";
import { replaceManopla } from "@/lib/no-manopla-filter";
import {
  clearNativeMediaSession,
  nativeArtworkSrc,
  setNativeMediaMetadata,
  setNativePlaybackState,
  setNativeActionHandler,
  setNativeSeekToHandler,
  setNativePositionState,
} from "@/lib/native-media-session";
import { maybeAskForReview } from "@/lib/app-review";
import { useBackLayer } from "@/lib/useBackLayer";

// Captures runs of Cyrillic letters (optionally hyphenated, e.g.
// "кто-то") as clickable tokens; everything else (spaces, punctuation)
// renders as plain text in between.
const WORD_SPLIT_REGEX = /([а-яёА-ЯЁ]+(?:-[а-яёА-ЯЁ]+)*)/gu;
const CYRILLIC_WORD_REGEX = /^[а-яёА-ЯЁ]+(?:-[а-яёА-ЯЁ]+)*$/u;

function tokenizeParagraph(text: string): string[] {
  return text.split(WORD_SPLIT_REGEX).filter((token) => token.length > 0);
}

/**
 * Знаки, которые ПРИКЛЕИВАЮТСЯ к слову перед ними (заход 7.240, задача 5).
 *
 * Слово — `<button>`, то есть неделимый блок строки: браузер вправе
 * перенести строку сразу за кнопкой, и точка уезжала на отдельную строку
 * («Дети сидят за одним большим столом» / «.»), а поле `px-0.5` кнопки
 * читалось как пробел перед знаком. В данных пробела нет (замер прода —
 * 0 мест из 325 рассказов). Лечится разметкой: слово и начало следующего
 * небуквенного токена до первого пробела — в одном `whitespace-nowrap`, а
 * у знака отрицательное поле, съедающее поле кнопки.
 */
const GLUED_PUNCTUATION_REGEX = /^[.,!?:;…»")\]]+/u;

function gluedPunctuation(next: string | undefined): string {
  if (!next || CYRILLIC_WORD_REGEX.test(next)) return "";
  return GLUED_PUNCTUATION_REGEX.exec(next)?.[0] ?? "";
}

function renderSentenceTokens(tokens: string[]) {
  return tokens.map((token, tokenIndex) => {
    if (CYRILLIC_WORD_REGEX.test(token)) {
      const glue = gluedPunctuation(tokens[tokenIndex + 1]);
      const word = (
        // No onClick prop here on purpose — see the wrapping
        // sentence <span>'s onClick, which delegates word
        // clicks via this data attribute instead of every
        // single word registering its own React click
        // handler (hundreds per long story).
        <button
          key={glue ? undefined : tokenIndex}
          type="button"
          data-word={token}
          // Номер токена внутри предложения. Нужен одному
          // классу слов — омографам: их клип привязан к
          // МЕСТУ, а не к словоформе (заход 7.168), и место
          // называется теми же индексами, что `itemKey`
          // вырезки: `<абзац>-<предложение>-<токен>`.
          data-token={tokenIndex}
          className="tap rounded px-0.5 transition-colors hover:bg-foreground/10 focus:bg-foreground/10 active:bg-foreground/10 focus:outline-none"
        >
          {token}
        </button>
      );
      if (!glue) return word;
      return (
        <span key={tokenIndex} className="whitespace-nowrap" data-rf-glued="">
          {word}
          <span className="-ml-0.5">{glue}</span>
        </span>
      );
    }
    const previous = tokens[tokenIndex - 1];
    const glued = previous !== undefined && CYRILLIC_WORD_REGEX.test(previous) ? gluedPunctuation(token) : "";
    const rest = token.slice(glued.length);
    return rest ? <span key={tokenIndex}>{rest}</span> : null;
  });
}


type TranslationState =
  | { status: "loading" }
  | { status: "done"; translation: string }
  | { status: "error" }
  /** Долг 360: запрос не дошёл до сервера вовсе — нет сети. */
  | { status: "offline" }
  /** Долг 160 (7.285): ответ идёт дольше `TRANSLATION_SLOW_MS` — ждём дальше,
   *  но говорим, что сеть медленная. */
  | { status: "slow" }
  /** Долг 160 (7.285): ответа нет `TRANSLATION_GIVE_UP_MS` — запрос снят,
   *  вместо вечного «Перевод…» — сообщение и «ещё раз». */
  | { status: "timeout" };

/**
 * Сроки ожидания перевода — долг 160, заход 7.285. Замер 16.11.2026
 * (Playwright, эмуляция сети DevTools): ответ словаря приходит за
 * ≈0,6–1,1 с на Fast 3G и ≈2,1 с на Slow 3G, а при оборванном соединении
 * «Перевод…» висел 30 с и дольше — срока у запроса не было вовсе. Порог
 * «медленно» — 3 с: дольше самого медленного нормального ответа. Отказ —
 * 12 с: сервер сам ждёт внешний словарь не дольше 5 с, и на Slow 3G
 * оставшегося запаса хватает с избытком.
 */
const TRANSLATION_SLOW_MS = 3000;
const TRANSLATION_GIVE_UP_MS = 12000;

interface PopoverPosition {
  top: number;
  left: number;
}

const POPOVER_WIDTH = 288;
const POPOVER_HEIGHT_ESTIMATE = 120;
const POPOVER_MARGIN = 8;

export interface StoryTextDict {
  translationLoading: string;
  translationError: string;
  /** Долг 360 (заход 7.247): перевод слова без сети. Отдельная фраза, а не
   *  `translationError`: «не удалось перевести» без интернета читается как
   *  поломка приложения, а причина одна — перевод спрашивает сервер. */
  translationOffline: string;
  /** Долг 160 (7.285): «Перевод…» дольше 3 с — сеть медленная. */
  translationSlow: string;
  /** Долг 160 (7.285): ответа нет 12 с — запрос снят. */
  translationTimeout: string;
  /** Долг 160 (7.285): кнопка «ещё раз» под ошибкой, обрывом и отказом. */
  translationRetry: string;
  wordListenLabel: string;
  /** Вариант В (заход 7.174): строка вместо молчащей кнопки у места
   *  омографа, для которого вырезки из озвучки его предложения нет. */
  wordStressDependsOnMeaning: string;
  closeLabel: string;
  playLabel: string;
  pauseLabel: string;
  skipBackLabel: string;
  skipForwardLabel: string;
  seekLabel: string;
  completedBadge: string;
}

export default function StoryText({
  storyId,
  audioStoryId,
  title,
  author,
  paragraphs,
  translationParagraphs,
  audioSegments,
  fullAudioUrl,
  sentenceOffsets,
  dict,
}: {
  /** Used as the localStorage key for per-story reading progress. Pass
   * `null` to disable progress tracking entirely — used for the
   * paywalled single-paragraph preview. */
  storyId: string | null;
  /** Тот же `Story.id`, но отдаётся ВСЕГДА, в том числе непокупателю.
   *  `storyId` выше означает «этому читателю сохраняем прогресс» и у
   *  превью за пейволом намеренно `null`; адрес места для озвучки слова
   *  от прогресса не зависит, а секрета в id нет — он и так стоит в
   *  адресной строке. Без него омограф в превью остался бы без вырезки
   *  (заход 7.168). */
  audioStoryId?: string | null;
  /** Shown on the lock screen / notification media controls via the Media
   * Session API — see the effect below. */
  title: string;
  author: string;
  paragraphs: string[];
  /** Spanish paragraphs aligned by index with `paragraphs` — rendered
   * permanently beneath each Russian paragraph (no toggle). */
  translationParagraphs?: string[];
  /** One narration clip per sentence, produced by generate-story-audio.ts.
   * Used when `fullAudioUrl` isn't available (a story concat-story-audio.ts
   * skipped — see its ELIGIBILITY note — or the paywalled preview, which
   * only ever gets per-sentence clips even for a fully-concatenated story,
   * see [id]/page.tsx). When neither this nor `fullAudioUrl` covers a
   * sentence, the reader falls back to browser TTS with no real
   * audio<->text sync. */
  audioSegments?: StoryAudioSegment[];
  /** One continuous mp3 for the whole story (concat-story-audio.ts) — the
   * preferred playback source whenever present: real background/lock-
   * screen playback (a single native <audio> element, not a chain of
   * per-sentence src swaps) and real seek/scrubbing, including on the
   * lock screen via Media Session's setPositionState. Must be paired with
   * `sentenceOffsets` covering every sentence, or it's ignored — see
   * hasFullAudio below. */
  fullAudioUrl?: string | null;
  /** Cumulative start offset (seconds) of each sentence within
   * `fullAudioUrl`, same order/length as buildStoryQueue(paragraphs) —
   * i.e. `Story.sentenceOffsetsJson`, already parsed. */
  sentenceOffsets?: number[] | null;
  dict: StoryTextDict;
}) {
  const [activeWord, setActiveWord] = useState<string | null>(null);
  const [popoverPosition, setPopoverPosition] = useState<PopoverPosition | null>(null);
  const [translation, setTranslation] = useState<TranslationState | null>(null);
  // Адрес оплаченного клипа для слова, по которому тапнули (долг 123).
  //
  // Состояний ТРИ, а не два, и это принципиально (ловушка 7.170): кнопка в
  // поповере появляется СРАЗУ, а ответ `/api/word-audio` приезжает позже,
  // поэтому «адреса ещё нет» и «адреса не будет» — разные вещи. Пока
  // `"loading"`, вариант В молчит; строку он показывает только после
  // ответа, сказавшего `audioUrl: null`.
  const [wordAudio, setWordAudio] = useState<
    { status: "loading" } | { status: "done"; url: string } | { status: "none" }
  >({ status: "loading" });
  const wordAudioUrl = wordAudio.status === "done" ? wordAudio.url : null;

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const sentenceRefs = useRef<Array<HTMLElement | null>>([]);

  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<(typeof READ_ALOUD_RATES)[number]>(1);
  const [readingQueueIndex, setReadingQueueIndex] = useState<number | null>(null);
  const [playerSticky, setPlayerSticky] = useState(false);
  // The site header is itself `sticky top-0` with a higher z-index — without
  // this offset, our sticky player would pin to the same y=0 and end up
  // hidden behind it as soon as the reader scrolls. Measured at runtime
  // (rather than a hardcoded height) since the header's height varies with
  // safe-area-inset padding on notched devices.
  const [navOffset, setNavOffset] = useState(0);
  const rateRef = useRef(rate);
  const playingRef = useRef(false);
  const pendingNextRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playerSentinelRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  // Every intentional cancel (pause, word click, seek, rate change [TTS
  // mode], unmount) bumps this counter. Each utterance/clip captures the
  // counter's value when it starts; its onend/onerror only act if the
  // counter is still at that value. This replaced an earlier boolean "was
  // this a manual cancel" flag, which had to be reset back to false by the
  // very callback it was guarding — if that callback never fired, the flag
  // got stuck true and silently killed the queue after one item. A
  // monotonic counter can't get stuck: a stale utterance/clip simply never
  // matches the current generation, no reset step required.
  const playbackGenRef = useRef(0);

  const [isCompletedBadge, setIsCompletedBadge] = useState(false);
  const [resumeQueueIndex, setResumeQueueIndex] = useState<number | null>(null);
  const resumeQueueIndexRef = useRef<number | null>(null);
  // Timestamp (Date.now()) until which the popover's "close on scroll"
  // listener below should ignore scroll events — set right before we
  // programmatically scrollIntoView() a sentence (seek, auto-advance,
  // resume), so seeking to a word's own sentence right after opening its
  // popover doesn't immediately scroll-close it again.
  const suppressScrollCloseUntilRef = useRef(0);
  /** Коробка слова, от которого открыта карточка, — нужна для повторной
   * доводки по настоящей высоте карточки (см. placeOutsidePinnedLayers). */
  const anchorRectRef = useRef<DOMRect | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  function setContainerScrollTop(container: HTMLElement, targetTop: number) {
    // A single instant write, not an eased rAF loop or CSS/native smooth
    // scroll — confirmed by direct testing that this exact page can leak a
    // sequence of scrollTop writes on this container into the outer
    // window's scroll position (the container's own box isn't always
    // fully inside the viewport — e.g. its bottom edge can sit below the
    // fold on a short mobile screen — and a RUN of scrollTop changes on it
    // gets treated like an in-progress scroll gesture bringing that box
    // into view, dragging the window along for the ride). A single
    // instant jump never reproduced it in testing, at every element
    // position tried. This trades the eased scroll animation for that
    // guarantee — an instant jump between two nearby sentences reads as a
    // small, unremarkable cut, not a jarring one.
    container.scrollTop = targetTop;
  }

  // Scrolls ONLY the reading pane, never Element.scrollIntoView() —
  // scrollIntoView walks up and animates EVERY scrollable ancestor, not
  // just the nearest one, so on this page it was also nudging the whole
  // window on every sentence auto-advance.
  function scrollSentenceIntoView(index: number) {
    const container = scrollContainerRef.current;
    const el = sentenceRefs.current[index];
    if (!container || !el) return;
    suppressScrollCloseUntilRef.current = Date.now() + 700;
    const elRect = el.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const targetTop = container.scrollTop + (elRect.top - containerRect.top);
    setContainerScrollTop(container, targetTop);
  }

  const queue = useMemo(() => buildStoryQueue(paragraphs), [paragraphs]);
  const sentenceTokens = useMemo(() => queue.map((item) => tokenizeParagraph(item.text)), [queue]);

  const paragraphGroups = useMemo(() => {
    const groups: { paragraphIndex: number; queueIndexes: number[] }[] = [];
    queue.forEach((item, queueIndex) => {
      const last = groups[groups.length - 1];
      if (!last || last.paragraphIndex !== item.paragraphIndex) {
        groups.push({ paragraphIndex: item.paragraphIndex, queueIndexes: [queueIndex] });
      } else {
        last.queueIndexes.push(queueIndex);
      }
    });
    return groups;
  }, [queue]);

  /**
   * ДОЛГ 169, ШАГ 3: ПРЕДЗАГРУЗКА ТОЛЬКО ВИДИМОГО АБЗАЦА.
   *
   * Не всего рассказа, и это не осторожность, а арифметика: в рассказе
   * 174 слова в среднем, а суточный потолок чужого сервиса ≈916 тапов НА
   * ВЕСЬ САЙТ. Абзац — 40–60 слов, и они у человека перед глазами.
   *
   * Спрашивается `/api/dictionary/bank` — адрес, который НЕ ХОДИТ НАРУЖУ
   * НИКОГДА (см. его же комментарий). Поэтому предзагрузка не может
   * потратить ни знака чужой квоты, сколько бы абзацев ни пролистали:
   * слова, которого нет в нашем банке, в ответе просто не будет, и оно
   * спросится по тапу, по одному.
   *
   * Абзац спрашивается ОДИН раз за жизнь вкладки (`prefetchedRef`) —
   * `IntersectionObserver` зовёт обработчик и на выход из экрана тоже, и
   * без этого признака прокрутка туда-обратно стоила бы запроса на
   * каждое пересечение.
   */
  const paragraphRefs = useRef<Map<number, HTMLElement>>(new Map());
  const paragraphIndexByElement = useRef<WeakMap<Element, number>>(new WeakMap());
  const prefetchedRef = useRef<Set<number>>(new Set());

  const paragraphWords = useMemo(() => {
    const byParagraph = new Map<number, string[]>();
    paragraphGroups.forEach((group) => {
      const words = group.queueIndexes.flatMap((queueIndex) =>
        (sentenceTokens[queueIndex] ?? []).filter((token) => CYRILLIC_WORD_REGEX.test(token)),
      );
      byParagraph.set(group.paragraphIndex, words);
    });
    return byParagraph;
  }, [paragraphGroups, sentenceTokens]);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const prefetch = (paragraphIndex: number) => {
      if (prefetchedRef.current.has(paragraphIndex)) return;
      prefetchedRef.current.add(paragraphIndex);
      // Спрашиваются только слова, которых вкладка ещё не знает: второй
      // абзац того же рассказа переспрашивает заметно меньше первого.
      const words = unknownWords(paragraphWords.get(paragraphIndex) ?? []);
      if (words.length === 0) return;
      void (async () => {
        try {
          const res = await fetch(`/api/dictionary/bank?words=${encodeURIComponent(words.join(","))}`);
          const data = await res.json().catch(() => null);
          if (res.ok && data?.translations && typeof data.translations === "object") {
            cacheTranslations(data.translations as Record<string, string>);
          }
        } catch {
          /* предзагрузка — ускорение, а не путь: молчим, тап спросит сам */
        }
      })();
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = paragraphIndexByElement.current.get(entry.target);
          if (index !== undefined) prefetch(index);
        }
      },
      { rootMargin: "200px" },
    );
    // `isConnected` — не перестраховка: React заменяет узел абзаца между
    // отрисовками, и карта успевает подержать ОТЦЕПЛЕННЫЙ узел.
    // Наблюдать его бессмысленно — видимым он не станет никогда.
    for (const [index, element] of [...paragraphRefs.current]) {
      if (element.isConnected) observer.observe(element);
      else paragraphRefs.current.delete(index);
    }
    return () => observer.disconnect();
  }, [paragraphWords]);

  const segmentUrlByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const segment of audioSegments ?? []) {
      map.set(`${segment.paragraphIndex}-${segment.sentenceIndex}`, segment.url);
    }
    return map;
  }, [audioSegments]);

  // One continuous file, the preferred mode — see fullAudioUrl's doc
  // comment above. Requires an offsets entry for every sentence in the
  // queue; a mismatch (stale data, or the paywalled preview truncating
  // `paragraphs` shorter than the full story the offsets were computed
  // against) falls through to the per-sentence/TTS modes below instead of
  // seeking into the wrong part of the file.
  const hasFullAudio = Boolean(fullAudioUrl) && sentenceOffsets != null && sentenceOffsets.length === queue.length;

  // Real narration drives playback whenever the story has ANY matching
  // per-sentence clips, not only when every single sentence does. A
  // story's text can drift out of sync with its once-generated audio (an
  // edit that splits or merges a sentence shifts every later
  // paragraphIndex-sentenceIndex key) — a real, confirmed case: 15 of 325
  // stories have a small number of sentences with no clip, the rest fully
  // covered. Requiring 100% coverage here used to throw away all of a
  // story's real audio over one missing sentence, silently downgrading
  // the whole reader to browser TTS (with no seek/skip support and much
  // less reliable pause/resume, especially on iOS Safari) — exactly what
  // real playback used to look like for those 15 stories. playSegmentAt()
  // below now narrates a missing sentence with TTS just for that one
  // sentence and hands back to real audio at the next one, so a handful
  // of gaps degrades a few sentences instead of the entire book. Only
  // relevant when hasFullAudio is false — a fully-concatenated story never
  // has a gap by construction (concat-story-audio.ts's own eligibility
  // check).
  const hasPerSentenceAudio = useMemo(
    () =>
      queue.length > 0 &&
      queue.some((item) => segmentUrlByKey.has(`${item.paragraphIndex}-${item.sentenceIndex}`)),
    [queue, segmentUrlByKey]
  );
  // "Some form of real (non-synthesized) audio is available" — drives UI
  // flags (skip buttons, media-session enablement) that don't care which
  // underlying mechanism is in play. Playback functions below always
  // check hasFullAudio first, since it takes priority whenever available.
  const hasRealAudio = hasFullAudio || hasPerSentenceAudio;
  // «Читать нечем» — теперь одно состояние: аварийного отката на голос
  // браузера в коде нет вовсе (заход 7.168), поэтому орган управления
  // «слушать» рисуется ровно тогда, когда есть НАСТОЯЩАЯ запись. Это же
  // делает правило `check:silent-listen` невыполнимым по построению.
  const canPlay = hasRealAudio;

  /** Largest sentence index whose offset is <= `time` — i.e. which
   * sentence `fullAudioUrl` is currently playing at that position.
   * `sentenceOffsets` is sorted ascending by construction (cumulative
   * durations), so a linear scan from the end is enough; queues are at
   * most ~60 sentences long in this library, no need for a binary search. */
  function indexAtTime(time: number): number {
    const offsets = sentenceOffsets ?? [];
    for (let i = offsets.length - 1; i >= 0; i--) {
      if (offsets[i] <= time) return i;
    }
    return 0;
  }

  // Отменяет проигрывающийся клип для цепочки очереди: следующий шаг
  // увидит, что поколение сменилось, и не продолжит.
  function cancelSpeech() {
    playbackGenRef.current += 1;
  }

  // Restore reading position on mount. A completed story reopens with just
  // the "read" badge; an in-progress one scrolls to and rings the saved
  // sentence once the queue is ready (see the effect below).
  useEffect(() => {
    if (!storyId) return;
    const stored = getStoryProgress(storyId);
    if (!stored) return;
    if (stored.isCompleted) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIsCompletedBadge(true);
      return;
    }
    resumeQueueIndexRef.current = stored.queueIndex;
    // Runs once on mount only — storyId is stable for the lifetime of this
    // component (a different story is a full route/component remount).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Background reconciliation with the server copy of this story's
  // progress (if the user is logged in) — deliberately does NOT re-jump
  // the reader once rendered, even if the server turns out to have a newer
  // position from another device: that would be a jarring scroll jump
  // mid-read. It only updates localStorage so the NEXT visit already
  // reflects it.
  useEffect(() => {
    if (!storyId) return;
    syncStoryProgress();
  }, [storyId]);

  // Applies the saved sentence position once the queue is ready, then
  // scrolls it to the top of the reading pane. Self-consuming: the ref is
  // cleared right away, so this is a no-op on every later queue change.
  useEffect(() => {
    const idx = resumeQueueIndexRef.current;
    resumeQueueIndexRef.current = null;
    if (idx === null || idx < 0 || idx >= queue.length) return;
    setResumeQueueIndex(idx);
    requestAnimationFrame(() => scrollSentenceIntoView(idx));
  }, [queue]);

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  // Audio -> text sync: whenever the active sentence changes (auto-advance
  // during playback, a manual seek, or the resume-position restore above),
  // keep it pinned to the top of the scroll container.
  useEffect(() => {
    if (readingQueueIndex === null) return;
    scrollSentenceIntoView(readingQueueIndex);
  }, [readingQueueIndex]);

  // УХОД СО СТРАНИЦЫ = ЗВУК ОСТАНОВЛЕН, ШТОРКА ПУСТА (заход 7.240, задача 2).
  //
  // Решение: рассказ — это чтение ВМЕСТЕ со звуком (подсветка строки,
  // тап по слову), а не подкаст; мини-проигрывателя на других вкладках
  // нет, значит звук без страницы нечем ни увидеть, ни остановить,
  // кроме шторки. Поэтому уход останавливает звук, а место чтения
  // остаётся (кольцо на строке и шкала — см. `displayQueueIndex`).
  //
  // До 7.240 здесь ставилась только пауза, а шторка оставалась в
  // состоянии «playing» без кнопок (эффект ниже снимал обработчики, но
  // не состояние): замер на эмуляторе — `PLAYING`, `actions=0`, время
  // бежит. Теперь карточка убирается целиком — и при уходе внутри
  // приложения (размонтирование), и когда документ умирает сам
  // (`pagehide`: перезагрузка, переход в сохранённую копию без сети).
  useEffect(() => {
    const audio = audioRef.current;
    const stopEverything = () => {
      if (pendingNextRef.current) clearTimeout(pendingNextRef.current);
      playbackGenRef.current += 1;
      cancelSpeech();
      audio?.pause();
      if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "none";
        navigator.mediaSession.metadata = null;
      }
      void clearNativeMediaSession();
    };
    window.addEventListener("pagehide", stopEverything);
    return () => {
      window.removeEventListener("pagehide", stopEverything);
      stopEverything();
    };
  }, []);

  // ОДИН ИСТОЧНИК ПРАВДЫ — САМ ЭЛЕМЕНТ <audio> (заход 7.240, задача 2).
  //
  // Кнопка плеера и шторка раньше верили только своему `playing`, а его
  // ставили наши обработчики. Если элемент остановил кто-то другой
  // (система забрала звук — звонок, другое приложение; WebView сам),
  // кнопка оставалась «⏸» при тишине — замерено на эмуляторе. Теперь
  // чужая пауза и чужой запуск переводят состояние сами.
  //
  // Свои паузы между предложениями (цепочка клипов, `playSegmentAt`)
  // помечены `ownPausesRef` и сюда не доходят — иначе кнопка и шторка
  // мигали бы на каждом предложении. Конец клипа (`ended`) тоже не
  // «чужая пауза»: очередь идёт дальше сама.
  const ownPausesRef = useRef(0);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onPause = () => {
      if (ownPausesRef.current > 0) {
        ownPausesRef.current -= 1;
        return;
      }
      if (audio.ended) return;
      if (playingRef.current) setPlaying(false);
    };
    const onPlay = () => {
      if (!playingRef.current) setPlaying(true);
    };
    audio.addEventListener("pause", onPause);
    audio.addEventListener("play", onPlay);
    return () => {
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("play", onPlay);
    };
  }, []);

  useEffect(() => {
    const header = document.querySelector("header");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (header) setNavOffset(header.getBoundingClientRect().height);
  }, []);

  // hasFullAudio mode: the <audio> element's `src` is set exactly once
  // here (never reassigned by a play/seek/click handler, unlike the
  // per-sentence chain's playSegmentAt()) — it's the same physical file
  // for the whole story, so there's nothing to swap. `timeupdate` maps
  // the element's real playback position back to a sentence index via
  // indexAtTime(), which is what drives the highlight/scroll/Media
  // Session position sync during playback; `ended` marks the story
  // complete, mirroring playSegmentAt()'s own end-of-queue handling.
  useEffect(() => {
    if (!hasFullAudio || !fullAudioUrl) return;
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.src !== fullAudioUrl) audio.src = fullAudioUrl;

    const handleTimeUpdate = () => {
      const index = indexAtTime(audio.currentTime);
      setReadingQueueIndex((prev) => {
        if (prev === index) return prev;
        // Only on an actual sentence change, not every ~250ms timeupdate
        // tick — mirrors playSegmentAt()'s per-advance bookkeeping.
        setResumeQueueIndex(null);
        setIsCompletedBadge(false);
        if (storyId) saveStoryProgress(storyId, { currentPage: index + 1, totalPages: queue.length, queueIndex: index });
        return index;
      });
    };
    const handleEnded = () => {
      setPlaying(false);
      setReadingQueueIndex(null);
      // Рассказ дослушан — спокойный момент для окна оценки (7.266).
      void maybeAskForReview();
    };
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("ended", handleEnded);
    return () => {
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("ended", handleEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasFullAudio, fullAudioUrl]);

  // Shrink the player into a compact floating bar once the reader scrolls
  // past where it originally sat, so Play/Pause/speed stay reachable.
  useEffect(() => {
    const sentinel = playerSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setPlayerSticky(!entry.isIntersecting), {
      threshold: 0,
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  /** url -> duration in seconds, filled in as clips are actually played
   * (see the `loadedmetadata` handler below) or explicitly probed by
   * getClipDuration() when a ±15s skip needs to know a clip it hasn't
   * played yet. */
  const clipDurationCacheRef = useRef<Map<string, number>>(new Map());

  function cacheClipDuration(url: string, duration: number) {
    if (Number.isFinite(duration) && duration > 0) clipDurationCacheRef.current.set(url, duration);
  }

  /** Resolves a clip's duration without playing it — used by skipBy() to
   * walk across sentence boundaries. Falls back to a rough 3s guess if the
   * probe errors or takes too long, so a flaky/slow load can't hang the
   * skip button forever. */
  function getClipDuration(url: string): Promise<number> {
    const cached = clipDurationCacheRef.current.get(url);
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve) => {
      const probe = new Audio();
      let settled = false;
      const finish = (value: number) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        const duration = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 3;
        cacheClipDuration(url, duration);
        finish(duration);
      };
      probe.onerror = () => finish(3);
      probe.src = url;
      setTimeout(() => finish(3), 4000);
    });
  }

  /** URLs already handed to the browser's own network/HTTP cache via
   * preloadSegment() below — a plain Set is enough since we only ever need
   * "have we already kicked this off", never to cancel it. */
  const preloadedUrlsRef = useRef<Set<string>>(new Set());

  /** Each real-audio sentence is a separate small file (a few seconds), so
   * every auto-advance in playSegmentAt() below needs a fresh network
   * fetch — on a real connection (not localhost) that fetch is exactly
   * what reads as "the story restarts": a silent stall between sentences
   * while the next clip downloads. Kicking off that fetch one sentence
   * ahead of time (while the current one is still playing) means it's
   * already sitting in the browser's HTTP cache by the time onended fires
   * below, so the `audio.load()` there resolves instantly instead of
   * stalling. A throwaway in-memory Audio object is enough to trigger the
   * fetch — it's never attached to the DOM or played.
   */
  function preloadSegment(index: number) {
    const item = queue[index];
    if (!item) return;
    const url = segmentUrlByKey.get(`${item.paragraphIndex}-${item.sentenceIndex}`);
    if (!url || preloadedUrlsRef.current.has(url)) return;
    preloadedUrlsRef.current.add(url);
    const preload = new Audio();
    preload.preload = "auto";
    preload.src = url;
  }

  /** Предложение, у которого настоящего клипа нет (дыра в покрытии — см.
   *  комментарий hasRealAudio), молча пропускается, и очередь идёт дальше.
   *  Ничем не подменяется: браузерного синтеза в коде нет (заход 7.168),
   *  а чужой голос посреди настоящей озвучки хуже пропуска — тот же обмен,
   *  что уже действовал для превью за пейволом (долг 114). */
  function advanceOverGap(index: number, generation: number) {
    if (playbackGenRef.current !== generation) return;
    const next = index + 1;
    if (next < queue.length) {
      playSegmentAt(next);
    } else {
      setPlaying(false);
      setReadingQueueIndex(null);
    }
  }

  /** `startOffset` seconds into the clip — used by skipBy() when a ±15s
   * skip lands mid-sentence rather than at its start. */
  function playSegmentAt(index: number, startOffset = 0) {
    const item = queue[index];
    if (!item) {
      setPlaying(false);
      setReadingQueueIndex(null);
      return;
    }
    const generation = playbackGenRef.current;
    const audio = audioRef.current;
    const url = segmentUrlByKey.get(`${item.paragraphIndex}-${item.sentenceIndex}`);
    if (!url || !audio) {
      advanceOverGap(index, generation);
      return;
    }
    setReadingQueueIndex(index);
    setResumeQueueIndex(null);
    setIsCompletedBadge(false);
    if (hasPerSentenceAudio) preloadSegment(index + 1);
    if (storyId) saveStoryProgress(storyId, { currentPage: index + 1, totalPages: queue.length, queueIndex: index });

    if (!audio.paused) {
      ownPausesRef.current += 1;
      audio.pause();
    }
    audio.src = url;
    // Explicit load() after reassigning src: setting .src alone is
    // supposed to trigger this per spec, but on several Android
    // Chrome/WebView builds an element that just fired `ended` and gets a
    // new `src` synchronously (as happens on every auto-advance below)
    // can be left in a stale readyState that makes the immediate play()
    // call below reject — reliably enough to be the leading real-world
    // explanation for "plays the first sentence, then silently stops" on
    // Android specifically. load() forces a clean reset before play().
    audio.load();
    audio.playbackRate = rateRef.current;
    audio.onloadedmetadata = () => {
      cacheClipDuration(url, audio.duration);
      if (startOffset > 0) audio.currentTime = Math.min(startOffset, audio.duration || startOffset);
    };
    audio.onended = () => {
      if (playbackGenRef.current !== generation) return;
      const next = index + 1;
      if (next < queue.length) {
        playSegmentAt(next);
      } else {
        setPlaying(false);
        setReadingQueueIndex(null);
        // Последняя фраза дослушана — спокойный момент для окна оценки (7.266).
        void maybeAskForReview();
      }
    };
    audio.onerror = () => {
      if (playbackGenRef.current !== generation) return;
      console.error("[StoryText audio] playback error for", url);
      setPlaying(false);
    };
    // The auto-advance case (index > 0, no fresh user gesture) is where a
    // rejected play() previously failed completely silently — the catch
    // below swallowed it with no log line and no retry, which is exactly
    // why this bug shipped invisibly: nothing in the console pointed at
    // it. Now it retries once after a tick (some Android builds need a
    // moment to settle after load() before play() succeeds) and always
    // logs if it still fails, so a real device report is debuggable
    // instead of a mystery "it just stops."
    audio.play().catch((err) => {
      if (playbackGenRef.current !== generation) return;
      // AbortError specifically means this exact play() call was
      // interrupted by a pause()/new src before it resolved — the
      // browser's normal, always-benign signal for "something else took
      // over," not a playback failure. Retrying it would either no-op or
      // race whatever caused the interruption, so it's excluded from both
      // the log and the retry below; every other rejection reason still
      // gets both, unchanged.
      if (err instanceof DOMException && err.name === "AbortError") return;
      console.error("[StoryText audio] play() rejected for", url, err);
      window.setTimeout(() => {
        if (playbackGenRef.current !== generation) return;
        audio.play().catch((retryErr) => {
          if (playbackGenRef.current !== generation) return;
          if (retryErr instanceof DOMException && retryErr.name === "AbortError") return;
          console.error("[StoryText audio] retry also rejected for", url, retryErr);
          setPlaying(false);
        });
      }, 150);
    });
  }

  /** ±15s skip when a single `fullAudioUrl` is playing — trivial compared
   * to the per-sentence version below, since there's one real seekable
   * timeline instead of a chain of separate clips to walk across. */
  function skipByFull(deltaSeconds: number) {
    const audio = audioRef.current;
    if (!audio) return;
    // До первого «▶» дорожка на 0, а место — в метке «продолжить отсюда»:
    // перемотка считается от места и переносит его (заход 7.255, видео
    // POCO 01.10 — ⏪ до «▶» уводил в ноль и затирал сохранённое место).
    const pendingResume = pendingResumeOffset(audio);
    const target = skipTarget(audio.currentTime, pendingResume, deltaSeconds, audio.duration);
    audio.currentTime = target;
    if (pendingResume === null) return;
    const index = indexAtTime(target);
    setReadingQueueIndex(index);
    setResumeQueueIndex(null);
    if (storyId) saveStoryProgress(storyId, { currentPage: index + 1, totalPages: queue.length, queueIndex: index });
  }

  /** ±15s skip, correctly crossing sentence boundaries (each clip is one
   * sentence, commonly just a few seconds — so 15s of real audio almost
   * always spans several of them). Walks the queue accumulating each
   * crossed clip's actual duration until `deltaSeconds` is used up, then
   * seeks into whichever sentence that lands on and re-syncs the
   * highlight/scroll there — same as any other seek. Per-sentence mode
   * only (no `fullAudioUrl`): a chain of per-sentence clips has no single
   * seekable timeline to walk, and skipBy() below routes a fullAudioUrl story to
   * skipByFull() instead of this function entirely. */
  async function skipByPerSentence(deltaSeconds: number) {
    if (!hasPerSentenceAudio || readingQueueIndex === null) return;
    const audio = audioRef.current;
    const currentItem = queue[readingQueueIndex];
    const currentUrl = currentItem
      ? segmentUrlByKey.get(`${currentItem.paragraphIndex}-${currentItem.sentenceIndex}`)
      : undefined;
    if (!audio || !currentUrl) return;

    const currentDuration =
      Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : await getClipDuration(currentUrl);

    if (deltaSeconds > 0) {
      const available = currentDuration - audio.currentTime;
      if (deltaSeconds <= available) {
        audio.currentTime += deltaSeconds;
        return;
      }
      let remaining = deltaSeconds - available;
      for (let index = readingQueueIndex + 1; index < queue.length; index++) {
        const item = queue[index];
        const url = segmentUrlByKey.get(`${item.paragraphIndex}-${item.sentenceIndex}`);
        if (!url) break;
        const duration = await getClipDuration(url);
        if (remaining <= duration) {
          setPlaying(true);
          playSegmentAt(index, remaining);
          return;
        }
        remaining -= duration;
      }
      setPlaying(true);
      playSegmentAt(queue.length - 1);
    } else {
      const backAmount = -deltaSeconds;
      if (backAmount <= audio.currentTime) {
        audio.currentTime -= backAmount;
        return;
      }
      let remaining = backAmount - audio.currentTime;
      for (let index = readingQueueIndex - 1; index >= 0; index--) {
        const item = queue[index];
        const url = segmentUrlByKey.get(`${item.paragraphIndex}-${item.sentenceIndex}`);
        if (!url) break;
        const duration = await getClipDuration(url);
        if (remaining <= duration) {
          setPlaying(true);
          playSegmentAt(index, Math.max(0, duration - remaining));
          return;
        }
        remaining -= duration;
      }
      setPlaying(true);
      playSegmentAt(0);
    }
  }

  /** Начало сохранённой строки, пока дорожка его ещё не получила (до
   * первого «▶», перемотки или тапа по строке), иначе `null`. */
  function pendingResumeOffset(audio: HTMLAudioElement): number | null {
    if (readingQueueIndex !== null || resumeQueueIndex === null || audio.currentTime !== 0) return null;
    return sentenceOffsets?.[resumeQueueIndex] ?? null;
  }

  function skipBy(deltaSeconds: number) {
    if (hasFullAudio) {
      skipByFull(deltaSeconds);
      return;
    }
    void skipByPerSentence(deltaSeconds);
  }

  function handlePlayPause() {
    if (queue.length === 0) return;
    if (hasFullAudio) {
      const audio = audioRef.current;
      if (!audio) return;
      if (playing) {
        audio.pause();
        setPlaying(false);
        return;
      }
      // Вернулись на страницу после ухода (звук остановлен, место чтения
      // помечено кольцом) — «▶» продолжает С ЭТОГО МЕСТА, а не с начала.
      const pendingResume = pendingResumeOffset(audio);
      if (pendingResume !== null) audio.currentTime = pendingResume;
      setPlaying(true);
      audio.play().catch(() => setPlaying(false));
      return;
    }
    if (hasPerSentenceAudio) {
      const audio = audioRef.current;
      if (!audio) return;
      if (playing) {
        audio.pause();
        setPlaying(false);
        return;
      }
      if (readingQueueIndex !== null && !audio.ended && audio.currentTime > 0) {
        setPlaying(true);
        audio.play().catch(() => setPlaying(false));
        return;
      }
      const startIndex =
        readingQueueIndex !== null && readingQueueIndex < queue.length - 1
          ? readingQueueIndex
          : (resumeQueueIndex ?? 0);
      setPlaying(true);
      playSegmentAt(startIndex);
      return;
    }

    // Настоящей записи нет вовсе — значит и органа управления нет:
    // `canPlay` ложно, плеер не отрисован. Подменять запись нечем (7.168).
  }

  function handleRateChange(nextRate: (typeof READ_ALOUD_RATES)[number]) {
    setRate(nextRate);
    rateRef.current = nextRate;
    if (hasRealAudio) {
      if (audioRef.current) audioRef.current.playbackRate = nextRate;
      return;
    }
  }

  // Text -> audio sync: clicking a sentence seeks playback straight to it.
  function handleSentenceClick(index: number) {
    if (!canPlay || queue.length === 0) return;
    if (hasFullAudio) {
      const audio = audioRef.current;
      const offset = sentenceOffsets?.[index];
      if (!audio || offset === undefined) return;
      audio.currentTime = offset;
      setReadingQueueIndex(index);
      setResumeQueueIndex(null);
      setIsCompletedBadge(false);
      if (storyId) saveStoryProgress(storyId, { currentPage: index + 1, totalPages: queue.length, queueIndex: index });
      setPlaying(true);
      audio.play().catch(() => setPlaying(false));
      return;
    }
    if (hasPerSentenceAudio) {
      setPlaying(true);
      playSegmentAt(index);
      return;
    }
  }

  function handleSentenceKeyDown(event: ReactKeyboardEvent, index: number) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    handleSentenceClick(index);
  }

  // Lock-screen / notification media controls, and the signal mobile
  // browsers use to decide a backgrounded tab's audio should keep playing
  // instead of being suspended — this is what "background playback" (play
  // with the app minimized or the screen locked) actually runs on, there's
  // no separate "enable background mode" switch to flip.
  //
  // This used to be ONE effect with no dependency array, so that the
  // handlers always closed over the latest playback state. That worked,
  // and it also meant the effect's CLEANUP ran before every single render:
  // each render set all seven action handlers to null, reassigned
  // `metadata`, and put the handlers back. The OS rebuilds its
  // notification / lock-screen player when either of those happens, and
  // that is what the owner saw on a phone on 30.08.2026 — the rewind
  // button on the pulled-down player blinking on and off for the whole
  // story. Measured on production before the fix, over 15s of playback:
  // metadata reassigned 4×, and every one of the seven handlers removed
  // and re-added 4× (once per sentence advance); after it, 1 and 1.
  //
  // The split below keeps what the no-deps version was buying and drops
  // what it was costing. The registered function is stable; it reads the
  // current implementation out of a ref when the OS calls it, so the
  // handlers still see the latest state without being re-registered.
  const mediaActionsRef = useRef<{
    play: () => void;
    pause: () => void;
    seekBackward: () => void;
    seekForward: () => void;
    previousTrack: () => void;
    nextTrack: () => void;
    seekTo: (seekTime: number) => void;
  }>({
    play: () => {},
    pause: () => {},
    seekBackward: () => {},
    seekForward: () => {},
    previousTrack: () => {},
    nextTrack: () => {},
    seekTo: () => {},
  });

  // No dependency array on purpose — this one is meant to run every
  // render, and it is now the ONLY thing that does. It writes to a ref and
  // touches no browser or OS state, so re-running it rebuilds nothing.
  useEffect(() => {
    mediaActionsRef.current = {
      play: () => handlePlayPause(),
      pause: () => handlePlayPause(),
      seekBackward: () => skipBy(-15),
      seekForward: () => skipBy(15),
      previousTrack: () => handleSentenceClick(Math.max(0, (readingQueueIndex ?? 0) - 1)),
      nextTrack: () => handleSentenceClick(Math.min(queue.length - 1, (readingQueueIndex ?? 0) + 1)),
      seekTo: (seekTime: number) => {
        const audioEl = audioRef.current;
        if (audioEl) audioEl.currentTime = seekTime;
      },
    };
  });

  const hasMediaSessionTarget = canPlay && queue.length > 0;

  // Handlers: registered once per (can we play at all, is there a
  // seekable timeline) and left alone after that.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!hasMediaSessionTarget) return;
    const ms = navigator.mediaSession;

    const play = () => mediaActionsRef.current.play();
    const pause = () => mediaActionsRef.current.pause();
    const seekBackward = () => mediaActionsRef.current.seekBackward();
    const seekForward = () => mediaActionsRef.current.seekForward();
    const previousTrack = () => mediaActionsRef.current.previousTrack();
    const nextTrack = () => mediaActionsRef.current.nextTrack();

    ms.setActionHandler("play", play);
    ms.setActionHandler("pause", pause);
    ms.setActionHandler("seekbackward", seekBackward);
    ms.setActionHandler("seekforward", seekForward);
    ms.setActionHandler("previoustrack", previousTrack);
    ms.setActionHandler("nexttrack", nextTrack);
    // Real lock-screen scrubbing — only possible with one genuine seekable
    // timeline (fullAudioUrl); the per-sentence chain has no single
    // duration to report, so that mode doesn't offer this action.
    ms.setActionHandler(
      "seekto",
      hasFullAudio
        ? (details) => {
            if (details.seekTime == null) return;
            mediaActionsRef.current.seekTo(details.seekTime);
          }
        : null
    );

    return () => {
      ms.setActionHandler("play", null);
      ms.setActionHandler("pause", null);
      ms.setActionHandler("seekbackward", null);
      ms.setActionHandler("seekforward", null);
      ms.setActionHandler("previoustrack", null);
      ms.setActionHandler("nexttrack", null);
      ms.setActionHandler("seekto", null);
    };
  }, [hasMediaSessionTarget, hasFullAudio]);

  // НАТИВНАЯ ПОЛОВИНА — ОТДЕЛЬНЫМ ЭФФЕКТОМ, И ЭТО ВЕСЬ СМЫСЛ ДОЛГА 152.
  //
  // До 13.09.2026 все четыре вызова `setNative*` стояли ВНУТРИ эффектов
  // выше, то есть ПОСЛЕ сторожа `"mediaSession" in navigator`. Лекарство
  // от болезни было заперто самой болезнью: в Android System WebView, на
  // котором работает оболочка, этого API нет вовсе (замерено на живом
  // телефоне 12.09.2026: `'mediaSession' in navigator` → false,
  // `MediaMetadata` → undefined), поэтому ни одна нативная строка не
  // выполнялась ни разу — карточки проигрывателя в шторке не было, а
  // `MediaSessionService` не стартовал (долг 111).
  //
  // Признак здесь ДРУГОЙ и не зависит от веб-API: `nativeOnly()` внутри
  // src/lib/native-media-session.ts спрашивает `Capacitor.isNativePlatform()`
  // и на вебе возвращает `undefined`, ничего не трогая. Поэтому эффект
  // безопасно живёт без всякого сторожа — на вебе он стоит ровно ничего.
  //
  // Зависимости те же, что у веб-половины, нарочно: обе половины обязаны
  // сниматься и ставиться в одну и ту же минуту, иначе шторка и страница
  // разойдутся в том, какая дорожка играет.
  useEffect(() => {
    if (!hasMediaSessionTarget) return;
    void setNativeActionHandler("play", () => mediaActionsRef.current.play());
    void setNativeActionHandler("pause", () => mediaActionsRef.current.pause());
    void setNativeActionHandler("seekbackward", () => mediaActionsRef.current.seekBackward());
    void setNativeActionHandler("seekforward", () => mediaActionsRef.current.seekForward());
    void setNativeActionHandler("previoustrack", () => mediaActionsRef.current.previousTrack());
    void setNativeActionHandler("nexttrack", () => mediaActionsRef.current.nextTrack());
    void setNativeSeekToHandler(hasFullAudio ? (seekTime) => mediaActionsRef.current.seekTo(seekTime) : null);

    return () => {
      void setNativeActionHandler("play", null);
      void setNativeActionHandler("pause", null);
      void setNativeActionHandler("seekbackward", null);
      void setNativeActionHandler("seekforward", null);
      void setNativeActionHandler("previoustrack", null);
      void setNativeActionHandler("nexttrack", null);
      void setNativeSeekToHandler(null);
    };
  }, [hasMediaSessionTarget, hasFullAudio]);

  // Metadata: only when the story itself changes. Reassigning it is what
  // makes the OS re-read the artwork.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!hasMediaSessionTarget) return;
    const artwork = [{ src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" }];
    // Mutating the browser's global MediaSession object is the API's only
    // interface — it's namespaced under `navigator` rather than a
    // local/ref.
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: author, artwork });
  }, [hasMediaSessionTarget, title, author]);

  // Метаданные, нативная половина — вне веб-сторожа (долг 152).
  // Обложка — картинкой (`nativeArtworkSrc`): относительный адрес Java
  // плагина не читает и рисует серый динамик (заход 7.240).
  useEffect(() => {
    if (!hasMediaSessionTarget) return;
    let cancelled = false;
    void nativeArtworkSrc().then((src) => {
      if (cancelled) return;
      void setNativeMediaMetadata({
        title,
        artist: author,
        artwork: [{ src, sizes: "192x192", type: "image/png" }],
      });
    });
    return () => {
      cancelled = true;
    };
  }, [hasMediaSessionTarget, title, author]);

  // Playback state: only when it actually flips.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!hasMediaSessionTarget) return;
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  }, [hasMediaSessionTarget, playing]);

  // Состояние воспроизведения, нативная половина — вне веб-сторожа (долг 152).
  useEffect(() => {
    if (!hasMediaSessionTarget) return;
    void setNativePlaybackState(playing);
  }, [hasMediaSessionTarget, playing]);

  // Position: this one genuinely has to follow playback, and unlike the
  // two above it does not rebuild anything — it updates the scrubber the
  // OS already drew.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (!hasMediaSessionTarget || !hasFullAudio) return;
    const audioEl = audioRef.current;
    if (!audioEl) return;
    if (!Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
    const state = {
      duration: audioEl.duration,
      playbackRate: rate,
      position: Math.min(audioEl.currentTime, audioEl.duration),
    };
    navigator.mediaSession.setPositionState(state);
  }, [hasMediaSessionTarget, hasFullAudio, playing, rate, readingQueueIndex]);

  // Ползунок, нативная половина — вне веб-сторожа (долг 152). Условия те
  // же, кроме самого веб-API: без настоящей одной дорожки (`hasFullAudio`)
  // сообщать ОС нечего — у цепочки по предложениям нет общей длительности.
  useEffect(() => {
    if (!hasMediaSessionTarget || !hasFullAudio) return;
    const audioEl = audioRef.current;
    if (!audioEl) return;
    if (!Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
    void setNativePositionState({
      duration: audioEl.duration,
      playbackRate: rate,
      position: Math.min(audioEl.currentTime, audioEl.duration),
    });
  }, [hasMediaSessionTarget, hasFullAudio, playing, rate, readingQueueIndex]);

  // Шкала показывает НАСТОЯЩЕЕ место: пока звучит — читаемую строку, а
  // когда звук остановлен уходом со страницы — сохранённое место чтения
  // (то же, что обведено кольцом). До 7.240 после возврата шкала была
  // пустой, хотя кольцо стояло на 7-й строке.
  const displayQueueIndex = readingQueueIndex ?? resumeQueueIndex;
  const progress =
    queue.length > 0 && displayQueueIndex !== null ? (displayQueueIndex + 1) / queue.length : 0;

  /**
   * ДОЛГ 158: «два голоса при тапе на слово во время чтения».
   *
   * Правило одно и держится этой парой функций: пока человек занят
   * словом, рассказ молчит, а как только со словом покончено — звучит
   * дальше С ТОГО ЖЕ МЕСТА.
   *
   * Пауза берётся у `handlePlayPause` — ТОЙ ЖЕ, что у кнопки, а не
   * собственным `audio.pause()`. Иначе состояние `playing` разошлось бы
   * с настоящим звуком, и кнопка плеера начала бы врать (заметка к долгу
   * в PROGRESS.md). По той же причине возврат — тоже `handlePlayPause`:
   * у полной дорожки он продолжает с `currentTime`, у цепочки по
   * предложениям — с `currentTime` текущего отрезка, и это ДВА разных
   * случая, которые уже разведены внутри неё.
   *
   * `resumeAfterWordRef` — «рассказ остановили МЫ, а не человек». Без
   * этого признака возврат случался бы и там, где человек сам нажал
   * паузу перед тапом, то есть мы включали бы звук против его воли.
   *
   * Возврат зовётся из ТРЁХ мест, и это не перестраховка: клип слова
   * может кончиться (`ended`), может быть остановлен второй нажатой 🔊
   * (`pause`), а может не зазвучать вовсе — сеть отвалилась, клипа нет,
   * человек просто закрыл карточку. Последний путь (`close`) и есть тот,
   * без которого рассказ замолчал бы навсегда.
   */
  const resumeAfterWordRef = useRef(false);

  function pauseForWord() {
    if (!playing) return;
    handlePlayPause();
    resumeAfterWordRef.current = true;
  }

  function resumeAfterWord() {
    if (!resumeAfterWordRef.current) return;
    resumeAfterWordRef.current = false;
    // Человек за это время нажал «играть» сам — второй вызов поставил бы
    // паузу, то есть возврат выключил бы звук.
    if (playing) return;
    handlePlayPause();
  }

  /** Номер последнего тапа — см. `handleWordClick`. */
  const tapGenRef = useRef(0);
  /** Запрос перевода в пути — снимается при закрытии карточки и по сроку. */
  const translateAbortRef = useRef<AbortController | null>(null);
  /** Последний тап — для кнопки «ещё раз» (долг 160). */
  const lastTapRef = useRef<{ word: string; wordEl: HTMLElement; queueIndex: number } | null>(null);

  /** Кнопка «ещё раз» под ошибкой, обрывом и отказом по сроку (долг 160):
   *  тот же тап по тому же слову. Озвучка при этом в сеть не идёт — её
   *  ответ уже в памяти вкладки (долг 172); перевод спрашивается снова. */
  function retryTranslation() {
    const last = lastTapRef.current;
    if (!last) return;
    void handleWordClick(last.word, last.wordEl, last.queueIndex);
  }

  async function handleWordClick(word: string, wordEl: HTMLElement, queueIndex: number) {
    lastTapRef.current = { word, wordEl, queueIndex };
    const rect = wordEl.getBoundingClientRect();
    // Место под карточку спрашивается у ОБЩЕГО УЧЁТА прижатых слоёв
    // (src/lib/pinned-layers.ts), а не считается здесь. До долга 159 эта
    // строка знала ровно одну величину — свою же оценку высоты — и
    // ставила карточку «над словом», не зная про плеер: замер 13.09.2026
    // на всех пяти телефонных ширинах давал 6 закрытых кнопок плеера из
    // 6 и перекрытие 76..90 px. Порядок предпочтений («сначала над
    // словом») в `placeInFreeBand` сохранён — изменилось только то, что
    // занятые полосы теперь известны.
    const top = placeOutsidePinnedLayers(rect, POPOVER_HEIGHT_ESTIMATE);
    const left = Math.min(
      Math.max(rect.left + rect.width / 2 - POPOVER_WIDTH / 2, POPOVER_MARGIN),
      window.innerWidth - POPOVER_WIDTH - POPOVER_MARGIN
    );
    anchorRectRef.current = rect;
    setPopoverPosition({ top, left });
    setActiveWord(word);
    // ДОЛГ 169, ШАГ 2. Слово, уже известное этой вкладке, показывается
    // БЕЗ ЕДИНОГО ЗАПРОСА — ни в наш сервер, ни тем более наружу. Сюда
    // попадает всё, что положила предзагрузка видимого абзаца (шаг 3), и
    // всё, что человек тапал раньше: в «Снегурочке» 126 тапаемых мест на
    // 93 различных словоформы, то есть треть тапов — повтор.
    // Номер тапа: ответ, приехавший для ПРЕЖНЕГО слова (человек закрыл
    // карточку и тапнул другое, пока сеть думала), сюда не пишется.
    const tap = ++tapGenRef.current;
    // «coger» → «agarrar» НА ПОКАЗЕ (7.320): память вкладки могла запомнить
    // ответ, полученный до фильтра на сервере.
    const remembered = readCachedTranslation(word);
    // «manopla» → «mitón» (7.327) — так же, на показе.
    const cached = remembered ? replaceManopla(replaceCoger(remembered, { russian: word }), { russian: word }) : null;
    setTranslation(cached ? { status: "done", translation: cached } : { status: "loading" });
    setWordAudio({ status: "loading" });
    // Озвучка и перевод спрашиваются НЕЗАВИСИМО: перевод ходит во внешний
    // сервис и падает сам по себе, а клип лежит в нашем банке. Один
    // общий `await` означал бы, что чужой отказ уносит с собой звук.
    void (async () => {
      try {
        // Адрес МЕСТА едет вместе со словом: у омографа общего клипа нет
        // и не будет, а вырезка из озвучки его собственного предложения
        // есть, и она верна только здесь (заход 7.168). Прочим словам
        // ответ от этих двух параметров не меняется.
        const at = queue[queueIndex];
        const atKey = at ? `${at.paragraphIndex}-${at.sentenceIndex}-${Number(wordEl.dataset.token)}` : null;
        const place =
          audioStoryId && atKey ? `&story=${encodeURIComponent(audioStoryId)}&at=${atKey}` : "";
        // Долг 172 (7.285): повтор того же слова не уходит в сеть — ответ
        // берётся из памяти вкладки (`word-audio-answers.ts`).
        const url = await askWordAudio(
          wordAudioKey(word, audioStoryId, atKey),
          `/api/word-audio?word=${encodeURIComponent(word)}${place}`,
        );
        if (tapGenRef.current !== tap) return;
        if (url) {
          setWordAudio({ status: "done", url });
          // Файл клипа начинает качаться сразу, а не по нажатию 🔊.
          preloadWordClip(url);
        }
        // 200 и `audioUrl: null` — это ШТАТНОЕ «клипа нет», а не сбой
        // (так отвечает `/api/word-audio`), и только оно включает вариант В.
        else setWordAudio({ status: "none" });
      } catch {
        /* сеть отказала — состояние не меняем: молчащая кнопка честнее
           строки «ударение зависит от смысла», которой мы не проверили */
      }
    })();
    if (cached) return;
    // Перевод из словаря — со сроками (долг 160, заход 7.285): через
    // `TRANSLATION_SLOW_MS` карточка говорит, что сеть медленная, через
    // `TRANSLATION_GIVE_UP_MS` запрос снимается — сообщение и «ещё раз».
    // До 7.285 оборванный запрос оставлял «Перевод…» навсегда.
    translateAbortRef.current?.abort();
    const controller = new AbortController();
    translateAbortRef.current = controller;
    let gaveUp = false;
    setTranslation({ status: "loading" });
    const slowTimer = setTimeout(() => {
      if (tapGenRef.current !== tap) return;
      setTranslation((current) => (current?.status === "loading" ? { status: "slow" } : current));
    }, TRANSLATION_SLOW_MS);
    const giveUpTimer = setTimeout(() => {
      gaveUp = true;
      controller.abort();
    }, TRANSLATION_GIVE_UP_MS);
    try {
      const res = await fetch(`/api/dictionary/translate?word=${encodeURIComponent(word)}`, {
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (tapGenRef.current !== tap) return;
      if (gaveUp) {
        setTranslation({ status: "timeout" });
        return;
      }
      if (!res.ok || typeof data?.translation !== "string" || !data.translation) {
        // Отказ чужого сервиса приходит с HTTP 200 и строкой, похожей на
        // перевод (долг 168) — узнаёт его сервер, а сюда доезжает
        // обычная ошибка. Карточка скажет `dict.translationError`, то
        // есть фразу на языке ученика, и ни одной английской строки он
        // не увидит.
        setTranslation({ status: "error" });
        return;
      }
      // На показе, а не только на сервере (7.320): ответ мог прийти из
      // недельной копии грани Vercel, браузера или кеша воркера `apis`.
      const shown = replaceCoger(data.translation, { russian: word });
      const clean = replaceManopla(shown, { russian: word });
      setTranslation({ status: "done", translation: clean });
      cacheTranslation(word, clean);
    } catch {
      // Долг 360. Сюда попадает только ОТКАЗ САМОГО ЗАПРОСА: ответ сервера,
      // даже 502, приходит выше, в `!res.ok`, и говорит прежней фразой.
      // Отказ запроса — это нет сети (или service worker без сети и без
      // копии ответа в кеше `apis`), и человек должен узнать причину.
      // Слово, переведённое раньше, сюда не доходит вовсе: его отдал кеш.
      if (tapGenRef.current !== tap) return;
      // Долг 160: запрос сняли МЫ по сроку — это не «нет сети», а «слишком
      // долго»; навигатор может быть онлайн при оборванном соединении.
      if (gaveUp) {
        setTranslation({ status: "timeout" });
        return;
      }
      setTranslation({ status: "offline" });
    } finally {
      clearTimeout(slowTimer);
      clearTimeout(giveUpTimer);
      if (translateAbortRef.current === controller) translateAbortRef.current = null;
    }
  }

  /**
   * Верхняя координата карточки, не накрывающая ни одного прижатого
   * слоя. Вынесено отдельной функцией, потому что зовётся дважды: по
   * ОЦЕНКЕ высоты — в момент нажатия, когда карточки ещё нет в DOM, и по
   * НАСТОЯЩЕЙ высоте — сразу после её появления.
   *
   * Второй вызов не украшение: оценка `POPOVER_HEIGHT_ESTIMATE` равна
   * 120, а настоящая карточка меряется 90..128 px (замер 13.09.2026), и
   * на разнице в 8 px карточка залезала бы на полосу, из которой её
   * только что вывели.
   */
  function placeOutsidePinnedLayers(anchor: DOMRect, height: number) {
    const { viewport, bands } = measurePinnedLayers();
    return placeInFreeBand({
      anchorTop: anchor.top,
      anchorBottom: anchor.bottom,
      height,
      margin: POPOVER_MARGIN,
      viewport,
      bands,
    });
  }

  function close() {
    // Ответы, ещё идущие по сети, закрытой карточке больше не нужны.
    tapGenRef.current += 1;
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    anchorRectRef.current = null;
    setActiveWord(null);
    setPopoverPosition(null);
    setTranslation(null);
    setWordAudio({ status: "loading" });
    // Долг 158: карточка закрыта — со словом покончено в любом исходе,
    // включая «клип так и не зазвучал».
    resumeAfterWord();
  }

  // «НАЗАД» ANDROID ЗАКРЫВАЕТ КАРТОЧКУ СЛОВА (решение владельца 27.12.2026,
  // заход 7.333; наблюдение 7.331). Карточка — не окно с `aria-modal` и не
  // портал, поэтому перепись `check:native-back` её не видела, и «назад»
  // уводил с рассказа. Закрывает тот же `close()`, что и крестик: перевод
  // отменяется, рассказ продолжает звучать так же (`resumeAfterWord`),
  // прокрутка не трогается.
  useBackLayer(activeWord !== null, close);

  /**
   * Доводка карточки по её НАСТОЯЩЕЙ высоте, а не по оценке.
   *
   * Зовётся не один раз, и это тоже замер, а не осторожность: карточка
   * рождается со строкой «Перевод…» (90 px), а после ответа словаря
   * становится 128 px — то есть вырастает НА 38 px вниз уже после того,
   * как место ей было выбрано. Поэтому зависимости — состояние перевода
   * и состояние звука, всё, от чего её высота зависит.
   *
   * `useLayoutEffect`, а не `useEffect`: поправка обязана лечь до
   * отрисовки кадра, иначе карточка на один кадр мигнёт поверх кнопок —
   * ровно того, от чего её уводят.
   *
   * Цикла здесь нет: новое значение ставится только когда оно отличается
   * больше чем на пиксель, а после поправки высота карточки не меняется.
   */
  useLayoutEffect(() => {
    const anchor = anchorRectRef.current;
    const element = popoverRef.current;
    if (!activeWord || !anchor || !element) return;
    const height = element.getBoundingClientRect().height;
    if (height <= 0) return;
    const top = placeOutsidePinnedLayers(anchor, height);
    setPopoverPosition((current) =>
      current && Math.abs(current.top - top) > 1 ? { ...current, top } : current,
    );
  }, [activeWord, translation, wordAudio]);

  useEffect(() => {
    if (!activeWord) return;
    // The popover is positioned with fixed viewport coordinates computed
    // at click time — close it on scroll rather than let it drift away
    // from the word it's supposed to be anchored to.
    const container = scrollContainerRef.current;
    const handleScroll = () => {
      if (Date.now() < suppressScrollCloseUntilRef.current) return;
      close();
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    container?.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      container?.removeEventListener("scroll", handleScroll);
    };
  }, [activeWord]);

  return (
    // Название и подпись для шторки СКАЧАННОЙ КОПИИ: там React не оживает,
    // и проигрыватель копии (`public/offline.html`) берёт их отсюда.
    // `data-rf-selectable`: слова здесь — кнопки, а текст рассказа в
    // приложении выделяться обязан (правило «рамы» в globals.css, 7.243).
    <div data-rf-story-title={title} data-rf-story-author={author} data-rf-selectable>
      {isCompletedBadge && (
        <div className="mb-4 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1.5 text-sm font-medium text-emerald-600 dark:text-emerald-400">
          <span aria-hidden="true">✓</span> {dict.completedBadge}
        </div>
      )}

      {hasRealAudio && <audio ref={audioRef} preload={hasFullAudio ? "metadata" : "none"} className="hidden" />}

      {canPlay && queue.length > 0 && (
        <>
          <div ref={playerSentinelRef} />
          <StoryAudioPlayer
            dict={dict}
            navOffset={navOffset}
            sticky={playerSticky}
            hasRealAudio={hasRealAudio}
            playing={playing}
            progress={progress}
            rate={rate}
            queueLength={queue.length}
            readingQueueIndex={displayQueueIndex}
            onSkipBack={() => skipBy(-15)}
            onSkipForward={() => skipBy(15)}
            onPlayPause={handlePlayPause}
            onSeek={handleSentenceClick}
            onRateChange={handleRateChange}
            audioRef={hasFullAudio ? audioRef : undefined}
            sentenceOffsets={hasFullAudio ? sentenceOffsets : null}
          />
        </>
      )}

      <div
        ref={scrollContainerRef}
        // overscroll-contain: without it, a *programmatic* scrollTo() on
        // this container (our own scrollSentenceIntoView(), called on
        // every sentence auto-advance) was also chaining into the outer
        // page scroll — moving the window even though only this inner
        // pane should move. That stray window scroll is what made the
        // `position: sticky` player jitter/flicker during playback: its
        // pinned position tracks window scroll, so it was fighting our
        // own auto-scroll every single sentence.
        className="flex max-h-[70dvh] flex-col gap-6 overflow-y-auto overscroll-contain rounded-2xl border border-black/10 p-4 text-lg leading-8 dark:border-white/30 sm:max-h-[75dvh] sm:p-6 sm:text-xl sm:leading-9"
      >
        {paragraphGroups.map((group) => (
          <div
            key={group.paragraphIndex}
            // Ссылка, а НЕ атрибут вроде `data-paragraph-index`, и это
            // решение: 330 замороженных URL сличаются по серверному
            // HTML, а новый атрибут на каждом абзаце 65 рассказов сдвинул
            // бы его. `ref` в разметку не попадает вовсе — номер абзаца
            // помнит карта рядом (долг 169, шаг 3).
            ref={(el) => {
              if (el) {
                paragraphRefs.current.set(group.paragraphIndex, el);
                paragraphIndexByElement.current.set(el, group.paragraphIndex);
              } else {
                paragraphRefs.current.delete(group.paragraphIndex);
              }
            }}
          >
            <p>
              {group.queueIndexes.map((queueIndex) => (
                <span
                  key={queueIndex}
                  ref={(el) => {
                    sentenceRefs.current[queueIndex] = el;
                  }}
                  /**
                   * АДРЕС КЛИПА ЭТОГО ПРЕДЛОЖЕНИЯ — ЗАХОД 7.231 (ОФЛАЙН-3).
                   *
                   * Тот же признак, что у `SpeakButton`, и по тем же двум
                   * причинам: кнопка «Descargar» собирает по нему список
                   * клипов рассказа, а каркас без сети по нему же
                   * озвучивает сохранённую копию — в копии React не
                   * оживает, и адрес клипа из неё иначе не достать.
                   *
                   * Соседний комментарий про `ref` вместо
                   * `data-paragraph-index` этому не противоречит: там
                   * отказались от атрибута ради серверного HTML 330
                   * замороженных адресов, а сличается он по `title`,
                   * `description`, `canonical` и `h1` — ни один из них
                   * этим атрибутом не меняется. И в отличие от номера
                   * абзаца, адрес клипа нужен ИМЕННО в разметке: `ref`
                   * в сохранённую копию не попадает.
                   */
                  data-rf-clip={
                    segmentUrlByKey.get(
                      `${queue[queueIndex]?.paragraphIndex}-${queue[queueIndex]?.sentenceIndex}`,
                    ) || undefined
                  }
                  role={canPlay ? "button" : undefined}
                  tabIndex={canPlay ? 0 : undefined}
                  // A tabIndex=0 element gets the browser's own native
                  // "scroll the newly-focused element into view" on click —
                  // separate from and in addition to our own
                  // scrollSentenceIntoView() call, and just as prone to
                  // cascading into a window-level scroll. Suppressing focus
                  // on mousedown (mouse/touch only, Tab-key focus is
                  // unaffected) avoids that duplicate, competing scroll —
                  // this was the other half of the sticky-player jitter.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event: ReactMouseEvent<HTMLElement>) => {
                    // Word buttons below deliberately carry no onClick of
                    // their own (see their comment) — with hundreds of
                    // Cyrillic words in a long story, giving each one its
                    // own React click prop measurably adds to hydration
                    // cost (Lighthouse TBT), so the popover lookup is
                    // handled here instead, via one delegated listener per
                    // sentence, matched back to the specific word element
                    // that was actually clicked.
                    const wordEl = (event.target as HTMLElement).closest<HTMLElement>("button[data-word]");
                    // ДОЛГ 158. Тап по СЛОВУ и тап по ПРЕДЛОЖЕНИЮ — два
                    // разных намерения, и до 13.09.2026 они склеивались:
                    // попадание в слово открывало карточку перевода И
                    // вдобавок звало `handleSentenceClick`, то есть
                    // перематывало чтение на начало этого предложения и
                    // продолжало читать. Отсюда и жалоба владельца: слово
                    // нажато ради произношения, а рассказ не замолкает —
                    // а после нажатия 🔊 звучат оба голоса сразу.
                    // Решение владельца: тап по слову СТАВИТ рассказ на
                    // паузу и возвращает его с того же места (не с начала
                    // предложения — поэтому перемотки здесь больше нет).
                    if (wordEl?.dataset.word) {
                      pauseForWord();
                      void handleWordClick(wordEl.dataset.word, wordEl, queueIndex);
                      return;
                    }
                    handleSentenceClick(queueIndex);
                  }}
                  onKeyDown={(event) => handleSentenceKeyDown(event, queueIndex)}
                  className={`rounded transition-colors ${canPlay ? "tap cursor-pointer hover:bg-foreground/5 active:bg-foreground/5" : ""} ${
                    readingQueueIndex === queueIndex ? "bg-amber-400/20 dark:bg-amber-400/10" : ""
                  } ${
                    resumeQueueIndex === queueIndex
                      ? "ring-2 ring-amber-400/50 ring-offset-4 ring-offset-background"
                      : ""
                  }`}
                >
                  {renderSentenceTokens(sentenceTokens[queueIndex])}
                </span>
              ))}
            </p>
            {translationParagraphs?.[group.paragraphIndex] && (
              <p className="mt-2 text-base leading-7 text-foreground/60 italic">
                {translationParagraphs[group.paragraphIndex]}
              </p>
            )}
          </div>
        ))}
      </div>

      {activeWord && popoverPosition && (
        <>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            onClick={close}
            className="fixed inset-0 z-40 cursor-default"
          />
          <div
            ref={popoverRef}
            data-testid="translation-popover"
            style={{ top: popoverPosition.top, left: popoverPosition.left, width: POPOVER_WIDTH }}
            className="fixed z-50 rounded-2xl border border-black/10 bg-background p-4 shadow-xl dark:border-white/15"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-lg font-medium">{activeWord}</span>
                {/* ВАРИАНТ В (заход 7.174). У места омографа, для которого
                    вырезки из озвучки его собственного предложения нет,
                    молчащая кнопка не объясняет ничего — вместо неё
                    печатается строка о том, что ударение у этого слова
                    зависит от смысла. Условий три, и все три обязательны:
                    ответ уже пришёл и сказал «клипа нет»; слово — омограф;
                    место называется (`audioStoryId`), то есть это тап по
                    слову ВНУТРИ рассказа, а не кнопка любой другой
                    поверхности. Серверный HTML от этого не меняется ни на
                    знак: и кнопка, и строка появляются после гидрации,
                    внутри поповера, которого в разметке нет вовсе. */}
                {wordAudio.status === "none" && isHomograph(activeWord) && audioStoryId ? (
                  <span
                    data-testid="stress-depends-note"
                    className="text-xs leading-snug text-foreground/60"
                  >
                    {dict.wordStressDependsOnMeaning}
                  </span>
                ) : (
                  <SpeakButton
                    key={wordAudioUrl ?? activeWord}
                    text={activeWord}
                    label={dict.wordListenLabel}
                    audioUrl={wordAudioUrl ?? undefined}
                    // Долг 158. Клип слова зазвучал — рассказ замолкает;
                    // кончился или остановлен — рассказ возвращается.
                    onPlay={pauseForWord}
                    onStop={resumeAfterWord}
                  />
                )}
              </div>
              <button
                type="button"
                onClick={close}
                aria-label={dict.closeLabel}
                data-testid="translation-popover-close"
                className="tap text-foreground/50 hover:text-foreground active:text-foreground"
              >
                ✕
              </button>
            </div>
            <p className="mt-2 text-sm text-foreground/70">
              {translation?.status === "loading" && dict.translationLoading}
              {translation?.status === "done" && translation.translation}
              {translation?.status === "error" && dict.translationError}
              {translation?.status === "offline" && dict.translationOffline}
              {translation?.status === "slow" && dict.translationSlow}
              {translation?.status === "timeout" && dict.translationTimeout}
            </p>
            {/* Долг 160 (7.285): из ошибки, обрыва и отказа по сроку есть
                выход — нажать ещё раз, не закрывая карточку. */}
            {(translation?.status === "error" ||
              translation?.status === "offline" ||
              translation?.status === "timeout") && (
              <button
                type="button"
                data-testid="translation-retry"
                onClick={retryTranslation}
                className="tap mt-2 inline-flex min-h-11 items-center rounded-full border border-black/10 px-4 text-sm font-semibold text-foreground/80 hover:border-foreground/40 active:border-foreground/40 dark:border-white/15"
              >
                {dict.translationRetry}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
