// @vitest-environment jsdom
import { ReadingLinkNavigation } from "../reading-links";
import { act, useContext, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defaultTheme,
  type Document,
  type PDFBlock,
  type ReaderAdapter,
  type ReaderEvents,
  type ReaderTheme,
  type SearchResult,
  type TranslationBlock,
  type Processing,
} from "@interleaf/core";
const fixture = vi.hoisted(() => ({
  events: undefined as ReaderEvents | undefined,
  ready: undefined as ReaderAdapter | undefined,
  notifyReady: undefined as
    ((adapter: ReaderAdapter, toc: []) => void) | undefined,
  translations: [] as TranslationBlock[],
  push: undefined as
    | ((
        event:
          | { event: "snapshot"; data: TranslationBlock[] }
          | { event: "translation"; data: TranslationBlock },
      ) => void)
    | undefined,
  signal: undefined as AbortSignal | undefined,
  processing: undefined as Processing | undefined,
}));
vi.mock("@interleaf/api", () => ({
  api: {
    assistance: vi.fn(async () => undefined),
    translationStream: vi.fn(
      async (
        _id: string,
        signal: AbortSignal,
        onEvent: NonNullable<typeof fixture.push>,
      ) => {
        fixture.push = onEvent;
        fixture.signal = signal;
        onEvent({ event: "snapshot", data: fixture.translations });
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    ),
    translate: vi.fn(async () => ({ queued: true })),
    process: vi.fn(async () => ({})),
  },
  blockImageURL: () => "/block-image.png",
}));
vi.mock("../chat/MessageMarkdown", () => ({
  MessageMarkdown: ({
    content,
    citationBlockId,
  }: {
    content: string;
    citationBlockId?: string;
  }) => {
    const navigate = useContext(ReadingLinkNavigation);
    return (
      <p>
        {content === "如图三" ? (
          <a
            href="#figure"
            onClick={(e) => {
              e.preventDefault();
              navigate?.(citationBlockId!, "figure:3");
            }}
          >
            {content}
          </a>
        ) : (
          content
        )}
      </p>
    );
  },
}));
const adapter = {
  open: vi.fn(async () => {}),
  getTOC: vi.fn(async () => []),
  getLocation: () => ({ type: "pdf", page: 1 }),
  goTo: vi.fn(async () => {}),
  next: vi.fn(async () => {}),
  previous: vi.fn(async () => {}),
  search: vi.fn(async () => []),
  getSelection: () => null,
  clearSelection: vi.fn(),
  highlight: vi.fn(async () => {}),
  setTheme: vi.fn(async () => {}),
  getContext: vi.fn(async () => ""),
  destroy: vi.fn(async () => {}),
  focusBlock: vi.fn(async () => {}),
  exitBlockFocus: vi.fn(),
  flashReference: vi.fn(),
  cancelBlockFocus: vi.fn(),
  followBlock: vi.fn(async () => {}),
  focusSentences: vi.fn(async () => {}),
  hoverBlock: vi.fn(),
  renderBlockImage: vi.fn(async () => new Blob()),
} as unknown as ReaderAdapter;
vi.mock("../InterleafView", () => ({
  InterleafView: ({
    events,
    onReady,
  }: {
    events: ReaderEvents;
    onReady: (a: ReaderAdapter, t: []) => void;
  }) => {
    fixture.events = events;
    fixture.notifyReady = onReady;
    useEffect(() => onReady(adapter, []), []);
    return <div>PDF 原文</div>;
  },
}));
import { PDFReadingView } from "./PDFReadingView";
let root: Root, host: HTMLDivElement;
const events = { location: vi.fn(), selection: vi.fn(), zoom: vi.fn() };
beforeEach(async () => {
  fixture.processing = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  fixture.translations = [
    {
      blockId: "p1-b1",
      sourceHash: "hash",
      status: "complete",
      sentences: [
        { source: "First sentence.", target: "第一句。" },
        { source: "Second sentence.", target: "第二句。" },
      ],
    },
  ];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await renderView();
});
async function renderView(
  theme: ReaderTheme = defaultTheme,
  extraBlocks: PDFBlock[] = [],
  searchResults: SearchResult[] = [],
  sidebarsOpen = { left: true, right: true },
  documentId = "doc",
  searchQuery = "",
  { onSearchScopeChanged, pageNavigation }: {
    onSearchScopeChanged?: () => void;
    pageNavigation?: ReactNode;
  } = {},
) {
  await act(async () =>
    root.render(
      <PDFReadingView
        sidebarsOpen={sidebarsOpen}
        processing={fixture.processing}
        document={{ id: documentId, type: "pdf" } as Document}
        theme={theme}
        annotations={[]}
        searchResults={searchResults}
        searchQuery={searchQuery}
        onSearchScopeChanged={onSearchScopeChanged}
        pageNavigation={pageNavigation}
        blocks={[
          {
            id: "p1-b1",
            page: 1,
            label: "text",
            text: "First sentence. Second sentence.",
            bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
          },
          ...extraBlocks,
        ]}
        events={events}
        onReady={(a) => {
          fixture.ready = a;
        }}
      />,
    ),
  );
}

it("keeps a leased sharp crop across unrelated streamed block updates", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:stable",
    revokeObjectURL: revoke,
  });
  const figure: PDFBlock = {
    id: "p2-b1",
    page: 2,
    label: "image",
    text: "",
    bounds: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 },
    image: "assets/p2-b1.png",
    imageSize: { width: 400, height: 200 },
  };
  await renderView(defaultTheme, [figure]);
  await click("流式对照");
  const image = host.querySelector<HTMLImageElement>(
    ".translation-document img",
  )!;
  Object.defineProperty(image, "naturalWidth", { value: 400 });
  Object.defineProperty(image, "naturalHeight", { value: 200 });
  await act(async () => image.dispatchEvent(new Event("load")));
  expect(image.getAttribute("src")).toBe("blob:stable");
  await renderView(defaultTheme, [
    figure,
    {
      id: "p3-b1",
      page: 3,
      label: "text",
      text: "New paragraph",
      bounds: { x: 0, y: 0, width: 1, height: 0.1 },
    },
  ]);
  expect(host.querySelector(".translation-document img")).toBe(image);
  expect(image.getAttribute("src")).toBe("blob:stable");
  expect(revoke).not.toHaveBeenCalled();
  expect(adapter.renderBlockImage).toHaveBeenCalledTimes(1);
});

it("waits for the new document's adapter before acquiring a same-id crop", async () => {
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:document",
    revokeObjectURL: vi.fn(),
  });
  const figure: PDFBlock = {
    id: "p2-b1",
    page: 2,
    label: "image",
    text: "",
    bounds: { x: 0, y: 0, width: 0.5, height: 0.2 },
    image: "assets/p2-b1.png",
    imageSize: { width: 400, height: 200 },
  };
  await renderView(defaultTheme, [figure]);
  await click("流式对照");
  await renderView(
    defaultTheme,
    [figure],
    [],
    { left: true, right: true },
    "second-document",
  );
  const image = host.querySelector<HTMLImageElement>(
    ".translation-document img",
  )!;
  Object.defineProperty(image, "naturalWidth", { value: 400 });
  await act(async () => image.dispatchEvent(new Event("load")));
  expect(adapter.renderBlockImage).not.toHaveBeenCalled();
  await act(async () => fixture.notifyReady!(adapter, []));
  expect(adapter.renderBlockImage).toHaveBeenCalledTimes(1);
});

it("shows a single failed-job message and retries only after an explicit click", async () => {
  fixture.processing = {
    documentId: "doc",
    enabled: true,
    phase: "translating",
    status: "failed",
    detail: "请先确认 AI 连接配置\n请先确认 AI 连接配置",
  } as Processing;
  fixture.translations = [
    { blockId: "p1-b1", sourceHash: "hash", status: "pending", sentences: [] },
  ];
  await renderView();
  await act(async () =>
    fixture.push!({ event: "snapshot", data: fixture.translations }),
  );
  await click("流式对照");
  const { api } = await import("@interleaf/api");
  expect(api.process).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("正在翻译中");
  expect(host.textContent?.split("请先确认 AI 连接配置")).toHaveLength(2);
  const retry = host.querySelector<HTMLButtonElement>(
    ".translation-warning button",
  );
  expect(retry).toBeTruthy();
  await act(async () => retry!.click());
  expect(api.process).toHaveBeenCalledExactlyOnceWith("doc");
});

it("uses repaired text for search and focuses the matching block", async () => {
  const results = await fixture.ready!.search("第二句");
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ blockId: "p1-b1", side: "translation" });
  await renderView(defaultTheme, [], results);
  await click("流式对照");
  expect(
    host
      .querySelector('[data-translation-block="p1-b1"]')
      ?.hasAttribute("data-search-hit"),
  ).toBe(true);
  await act(async () => fixture.ready!.focusLocation!(results[0].location));
  expect(adapter.focusBlock).toHaveBeenCalledWith("p1-b1", "parallel");
});

it("focuses the translated search hit without moving the paused original", async () => {
  const results = await fixture.ready!.search("第二句");
  await renderView(defaultTheme, [], results, undefined, "doc", "第二句");
  await click("流式对照");
  const { pane } = translationGeometry();
  await click("同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  vi.mocked(adapter.flashReference!).mockClear();
  await act(async () =>
    fixture.ready!.focusLocation!(results[0].location, results[0].side),
  );
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  expect(adapter.flashReference).not.toHaveBeenCalled();
  expect(pane.scrollTop).toBeGreaterThan(0);
  expect(fixture.events!.readingAnchor).toBeUndefined();
  expect(pane.querySelector('[data-translation-block="p1-b1"][data-search-hit]')).not.toBeNull();
});

it("notifies when a flow content switch changes search scope without changing the adapter", async () => {
  const onScopeChanged = vi.fn();
  await renderView(defaultTheme, [], [], undefined, "doc", "", {
    onSearchScopeChanged: onScopeChanged,
  });
  const reader = fixture.ready;
  expect(onScopeChanged).not.toHaveBeenCalled();
  await click("流式对照");
  expect(fixture.ready).toBe(reader);
  expect(onScopeChanged).toHaveBeenCalledOnce();
});

it("retains PDF.js search on pages without parsed blocks", async () => {
  adapter.getPageCount = () => 2;
  vi.mocked(adapter.search).mockResolvedValueOnce([
    { id: "2", excerpt: "raw page", location: { type: "pdf", page: 2 } },
  ]);
  const results = await fixture.ready!.search("raw");
  expect(results).toMatchObject([
    { id: "2", location: { type: "pdf", page: 2 } },
  ]);
  delete adapter.getPageCount;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const flow = label === "流式对照";
  if (flow) label = "对照";
  if (label === "原页") label = "原文";
  const button = Array.from(
    host.querySelectorAll<HTMLButtonElement>("button"),
  ).find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  )!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
  if (flow && !vi.isFakeTimers()) {
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
  }
}
it("switches modes without recreating the PDF or marking the opposite selection", async () => {
  await click("流式对照");
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  await act(async () =>
    fixture.events!.selection({
      text: "Second",
      location: {
        type: "pdf",
        page: 1,
        rects: [{ x: 0.1, y: 0.25, width: 0.2, height: 0.02 }],
      },
    }),
  );
  const marked = host.querySelector('[data-sentence="1"]');
  expect(marked?.hasAttribute("data-linked")).toBe(false);
  expect(
    host.querySelector('[data-sentence="0"]')?.hasAttribute("data-linked"),
  ).toBe(false);
  await click("译文");
  expect(host.querySelector(".translation-source")?.hasAttribute("inert")).toBe(
    true,
  );
  await click("原页");
  expect(host.querySelector(".translation-document")).toBeNull();
  expect(adapter.destroy).not.toHaveBeenCalled();
});
it("restores fit-width when opening a PDF and switching between source and parallel", async () => {
  const zoomed = { ...defaultTheme, zoom: 1.8 };
  await renderView(zoomed, [], [], undefined, "zoomed-doc");
  expect(events.zoom).toHaveBeenCalledExactlyOnceWith("width");
  events.zoom.mockClear();
  await renderView(zoomed, [], [], undefined, "zoomed-doc");
  expect(events.zoom).not.toHaveBeenCalled();

  await click("流式对照");
  expect(events.zoom).toHaveBeenCalledExactlyOnceWith("width");
  expect(adapter.exitBlockFocus).toHaveBeenCalledOnce();
  events.zoom.mockClear();
  await click("原页");
  expect(events.zoom).toHaveBeenCalledExactlyOnceWith("width");
  expect(adapter.exitBlockFocus).toHaveBeenCalledTimes(2);
});
it("keeps the translated selection and navigation metadata without marking the original", async () => {
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal(
    "Highlight",
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  await click("流式对照");
  const sentence = host.querySelector('[data-sentence="1"] p')!;
  await act(async () =>
    sentence.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })),
  );
  const range = document.createRange();
  range.selectNodeContents(sentence);
  Object.assign(range, {
    getBoundingClientRect: () => new DOMRect(200, 100, 80, 20),
  });
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  expect(
    [...highlights.get("interleaf-translation-selection")!][0].toString(),
  ).toBe("第二句。");
  expect(
    host
      .querySelector(".translation-document")
      ?.hasAttribute("data-compact-selection"),
  ).toBe(true);
  await act(async () =>
    sentence.dispatchEvent(new MouseEvent("pointerup", { bubbles: true })),
  );
  expect(events.selection).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: "第二句。",
      location: expect.objectContaining({
        quote: "Second sentence.",
        translation: expect.objectContaining({
          blockId: "p1-b1",
          sentenceIndexes: [1],
        }),
      }),
    }),
  );
  expect(adapter.focusSentences).not.toHaveBeenCalledWith(
    "p1-b1",
    ["Second sentence."],
    true,
  );
  const selected = fixture.ready!.getSelection()!;
  expect(selected.location.sentenceLink).toBeUndefined();
  const prepared = await fixture.ready!.prepareAnnotation!(selected);
  expect(prepared.location.translation).toEqual(selected.location.translation);
  expect(prepared.location.sentenceLink).toBeUndefined();
  const { pane } = translationGeometry();
  await click("同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () => fixture.ready!.focusLocation!(prepared.location));
  expect(pane.scrollTop).toBe(400);
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  await act(async () => fixture.ready!.clearSelection());
  expect(events.selection).toHaveBeenLastCalledWith(null);
  document.dispatchEvent(new Event("selectionchange"));
  expect(highlights.has("interleaf-translation-selection")).toBe(false);
});
it("follows the visible middle translation at page width when entering parallel mode", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await click("译文");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>("[data-translation-block]")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () => new DOMRect(0, 80, 600, 400);
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(adapter.followBlock).not.toHaveBeenCalled();
  await click("流式对照");
  expect(adapter.followBlock).toHaveBeenCalledExactlyOnceWith(
    { blockId: "p1-b1", fraction: 0.5 },
    { smooth: false },
  );
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  await renderView({ ...defaultTheme, translationFontSize: 1.2 });
  expect(adapter.followBlock).toHaveBeenCalledTimes(1);
  await click("译文");
  await click("流式对照");
  expect(adapter.followBlock).toHaveBeenCalledTimes(2);
});

it("chooses the source viewport's middle block before resizing, even with a stale reading anchor", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await renderView(defaultTheme, [
    {
      id: "p1-b2",
      page: 1,
      label: "text",
      text: "Middle block.",
      bounds: { x: 0.1, y: 0.55, width: 0.3, height: 0.1 },
    },
  ]);
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0 }),
  );
  const source = document.createElement("div");
  source.className = "pdf-container";
  source.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const page = document.createElement("div");
  page.className = "page";
  page.dataset.pageNumber = "1";
  page.getBoundingClientRect = () => new DOMRect(0, -300, 1000, 1000);
  source.append(page);
  host.querySelector(".translation-source")!.append(source);
  await click("流式对照");
  expect(adapter.followBlock).toHaveBeenCalledExactlyOnceWith(
    { blockId: "p1-b2", fraction: 0.5 },
    { smooth: false },
  );
  await click("交换原文和译文");
  expect(adapter.followBlock).toHaveBeenCalledTimes(1);
  await click("原页");
  await click("流式对照");
  expect(adapter.followBlock).toHaveBeenLastCalledWith(
    { blockId: "p1-b2", fraction: 0.5 },
    { smooth: false },
  );
  expect(adapter.focusBlock).not.toHaveBeenCalled();
});

it("navigates to the matching bibliography block and restores the translated viewport fraction", async () => {
  await renderView(defaultTheme, [
    {
      id: "p9-first",
      page: 9,
      label: "text",
      text: "Before references",
      bounds: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
    },
    {
      id: "p9-ref",
      page: 9,
      label: "reference_content",
      text: "[6] Reference",
      bounds: { x: 0.1, y: 0.6, width: 0.3, height: 0.2 },
    },
  ]);
  await click("译文");
  const { pane } = translationGeometry();
  const beforeReference = host.querySelector<HTMLElement>(
    '[data-translation-block="p9-first"]',
  )!;
  beforeReference.getBoundingClientRect = () =>
    new DOMRect(40, 900 - pane.scrollTop, 520, 200);
  const reference = host.querySelector<HTMLElement>(
    '[data-translation-block="p9-ref"]',
  )!;
  reference.getBoundingClientRect = () =>
    new DOMRect(40, 1200 - pane.scrollTop, 520, 200);
  pane.scrollTop = 400;
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  const origin = fixture.ready!.getLocation();
  expect(origin).toEqual({ type: "pdf", page: 1, x: 0.1, y: 0.35 });
  await act(async () =>
    fixture.ready!.goTo({ type: "pdf", page: 9, x: 0.1, y: 0.7 }),
  );
  expect(pane.scrollTop).toBeCloseTo(1000);
  expect(fixture.ready!.isNear?.(origin)).toBe(false);
  await act(async () => fixture.ready!.goTo(origin));
  expect(pane.scrollTop).toBeCloseTo(400);
  expect(fixture.ready!.isNear?.(origin)).toBe(true);
});

it("renders an incoming paragraph while the subscription remains open", async () => {
  await click("流式对照");
  const block = fixture.translations[0];
  await act(async () =>
    fixture.push!({
      event: "snapshot",
      data: [{ ...block, status: "pending", sentences: [] }],
    }),
  );
  expect(host.textContent).toContain("正在翻译中");
  expect(host.textContent).not.toContain("优先翻译");
  await act(async () => fixture.push!({ event: "translation", data: block }));
  expect(host.textContent).toContain("第一句。");
  expect(fixture.signal!.aborted).toBe(false);
});

it("links block hover in both directions and clears it without changing sentence selections", async () => {
  await click("流式对照");
  vi.mocked(adapter.focusSentences!).mockClear();
  await act(async () =>
    fixture.events!.blockHover?.({
      id: "p1-b1",
    } as import("@interleaf/core").PDFBlock),
  );
  const block = host.querySelector<HTMLElement>(
    '[data-translation-block="p1-b1"]',
  )!;
  expect(block.hasAttribute("data-hovered")).toBe(true);
  await act(async () => fixture.events!.blockHover?.(null));
  expect(block.hasAttribute("data-hovered")).toBe(false);
  await act(async () =>
    block.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith("p1-b1");
  expect(block.hasAttribute("data-hovered")).toBe(true);
  await act(async () =>
    block.dispatchEvent(
      new MouseEvent("pointerout", { bubbles: true, relatedTarget: host }),
    ),
  );
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith(null);
  expect(block.hasAttribute("data-hovered")).toBe(false);
  expect(adapter.focusSentences).not.toHaveBeenCalled();
  expect(adapter.clearSelection).not.toHaveBeenCalled();
  await act(async () =>
    block.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
  );
  await click("原页");
  expect(adapter.hoverBlock).toHaveBeenLastCalledWith(null);
});

it("supports explicit block focus in source and parallel modes", async () => {
  expect(adapter.focusBlock).not.toHaveBeenCalled();
  await act(async () =>
    fixture.events!.blockFocus?.({
      id: "p1-b1",
      page: 1,
      bounds: { x: 0, y: 0 },
    } as PDFBlock),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "source");
  await click("流式对照");
  await act(async () =>
    fixture.events!.blockFocus?.({
      id: "p1-b1",
      page: 1,
      bounds: { x: 0, y: 0 },
    } as PDFBlock),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
});

it("focuses the paragraph containing a saved annotation like clicking it", async () => {
  await renderView(defaultTheme, [
    {
      id: "p1-b2",
      page: 1,
      label: "text",
      text: "Lower paragraph.",
      bounds: { x: 0.1, y: 0.55, width: 0.3, height: 0.2 },
    },
  ]);
  // Source selections store only rects; the page origin must not win.
  await act(async () =>
    fixture.ready!.focusLocation?.({
      type: "pdf",
      page: 1,
      quote: "Lower",
      rects: [{ x: 0.12, y: 0.6, width: 0.1, height: 0.02 }],
    }),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b2", "source");
  await click("流式对照");
  await act(async () =>
    fixture.ready!.focusLocation?.({
      type: "pdf",
      page: 1,
      translation: {
        blockId: "p1-b1",
        sourceHash: "hash",
        sentenceIndexes: [1],
        start: 0,
        end: 3,
      },
    }),
  );
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
  expect(adapter.goTo).not.toHaveBeenCalled();
});

it("can disable automatic original centering while reading the translation", async () => {
  await click("流式对照");
  vi.mocked(adapter.focusBlock!).mockClear();
  const centerButton = host.querySelector<HTMLButtonElement>(
    '[aria-label="同步滚动"]',
  )!;
  expect(centerButton.getAttribute("aria-pressed")).toBe("true");
  await act(async () => centerButton.click());
  expect(
    host.querySelector('[aria-label="同步滚动"]')?.getAttribute("aria-pressed"),
  ).toBe("false");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>("[data-translation-block]")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () => new DOMRect(0, 80, 600, 400);
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  expect(pane.scrollTop).toBe(0);
  expect(host.querySelector("[data-focused]")).toBeNull();
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).not.toHaveBeenCalled();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="同步滚动"]')!.click();
  });
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 20 }));
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).toHaveBeenLastCalledWith(
    { blockId: "p1-b1", fraction: 0.55 },
    { smooth: false },
  );
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="同步滚动"]')!.click();
  });
  const translatedBlock = host.querySelector<HTMLElement>(
    "[data-translation-block]",
  )!;
  await act(async () => {
    translatedBlock.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
});

function translationGeometry(height = 200) {
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  const block = pane.querySelector<HTMLElement>("[data-translation-block]")!;
  Object.defineProperties(pane, {
    clientWidth: { value: 600, configurable: true },
    clientHeight: { value: 600, configurable: true },
    scrollHeight: { value: 2400, configurable: true },
  });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  block.getBoundingClientRect = () =>
    new DOMRect(40, 600 - pane.scrollTop, 520, height);
  return { pane, block };
}

it("exposes source anchors only while source input owns reading, even without sync", async () => {
  expect(fixture.events!.readingAnchor).toBeTypeOf("function");
  await click("流式对照");
  const sourceEvents = fixture.events!;
  const source = host.querySelector<HTMLElement>(".translation-source")!;
  const { pane } = translationGeometry();
  await act(async () =>
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  // The PDF engine checks this optional consumer before reading page geometry.
  expect(sourceEvents.readingAnchor).toBeUndefined();
  await act(async () =>
    source.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  expect(sourceEvents.readingAnchor).toBeTypeOf("function");
  await click("同步滚动");
  expect(fixture.events!.readingAnchor).toBeTypeOf("function");
  await act(async () =>
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  expect(fixture.events!.readingAnchor).toBeUndefined();
  await click("译文");
  await act(async () =>
    source.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  expect(fixture.events!.readingAnchor).toBeUndefined();
  await click("原页");
  await act(async () =>
    source.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  expect(fixture.events!.readingAnchor).toBeTypeOf("function");
});

it("withholds source anchors during focus and native translation selection", async () => {
  await click("流式对照");
  const source = host.querySelector<HTMLElement>(".translation-source")!;
  let finish!: () => void;
  vi.mocked(adapter.focusBlock!).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () =>
    fixture.events!.blockFocus!({
      id: "p1-b1",
      page: 1,
      bounds: { x: 0.1, y: 0.2 },
    } as PDFBlock),
  );
  expect(fixture.events!.readingAnchor).toBeUndefined();
  await act(async () => finish());
  await act(async () =>
    source.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  expect(fixture.events!.readingAnchor).toBeTypeOf("function");
  await act(async () =>
    host
      .querySelector("[data-translation-block]")!
      .dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      ),
  );
  await act(async () =>
    source.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  );
  expect(fixture.events!.readingAnchor).toBeUndefined();
  await act(async () => window.dispatchEvent(new Event("pointerup")));
  expect(fixture.events!.readingAnchor).toBeTypeOf("function");
});

it.each(["source", "mode", "document", "unmount"])(
  "drops queued translation following after %s transition",
  async (transition) => {
    await click("流式对照");
    const sourceEvents = fixture.events!;
    const { pane, block } = translationGeometry();
    const measure = vi.spyOn(block, "getBoundingClientRect");
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
    vi.mocked(adapter.followBlock!).mockClear();
    await act(async () => {
      pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      pane.dispatchEvent(new Event("scroll"));
    });
    expect(frames.size).toBe(1);
    if (transition === "source")
      await act(async () =>
        host
          .querySelector(".translation-source")!
          .dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
      );
    else if (transition === "mode") await click("原页");
    else if (transition === "document")
      await renderView(defaultTheme, [], [], undefined, "next-doc");
    else await act(async () => root.render(null));
    await act(async () => {
      for (const callback of [...frames.values()]) callback(0);
    });
    expect(measure).not.toHaveBeenCalled();
    expect(adapter.followBlock).not.toHaveBeenCalled();
    if (transition === "document" || transition === "unmount")
      expect(sourceEvents.readingAnchor).toBeUndefined();
  },
);
it("follows consecutive manual translation scrolls immediately without restarting smooth motion", async () => {
  await click("流式对照");
  const { pane } = translationGeometry(1000);
  vi.mocked(adapter.followBlock!).mockClear();
  for (const top of [500, 550, 600]) {
    await act(async () => {
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 50 }),
      );
      pane.scrollTop = top;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(requestAnimationFrame);
    });
    expect(adapter.followBlock).toHaveBeenLastCalledWith(
      { blockId: "p1-b1", fraction: (top - 300) / 1000 },
      { smooth: false },
    );
  }
  expect(adapter.followBlock).toHaveBeenCalledTimes(3);
});

it("locates the reading anchor deep in a long translation without measuring every earlier paragraph", async () => {
  await renderView(
    defaultTheme,
    Array.from({ length: 256 }, (_, index) => ({
      id: `long-${index}`,
      page: index + 2,
      label: "text",
      text: `Paragraph ${index}`,
      bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.3 },
    })),
  );
  await click("流式对照");
  const pane = host.querySelector<HTMLElement>(".translation-document")!;
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  const nodes = [
    ...pane.querySelectorAll<HTMLElement>("[data-translation-block]"),
  ];
  let measurements = 0;
  nodes.forEach((node, index) => {
    node.getBoundingClientRect = () => {
      measurements++;
      return new DOMRect(40, 300 + index * 120 - pane.scrollTop, 520, 120);
    };
  });
  vi.mocked(adapter.followBlock!).mockClear();
  await act(async () => {
    pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 }));
    pane.scrollTop = 128 * 120 + 60;
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).toHaveBeenLastCalledWith(
    { blockId: nodes[128].dataset.translationBlock, fraction: 0.5 },
    { smooth: false },
  );
  expect(measurements).toBeLessThan(30);
});

it("maps small translation scrolls continuously through the space between paragraphs", async () => {
  await renderView(defaultTheme, [
    {
      id: "next-paragraph",
      page: 1,
      label: "text",
      text: "Next paragraph.",
      bounds: { x: 0.1, y: 0.8, width: 0.3, height: 0.1 },
    },
  ]);
  await click("流式对照");
  const { pane, block } = translationGeometry(100);
  block.getBoundingClientRect = () =>
    new DOMRect(40, 100 - pane.scrollTop, 520, 100);
  const next = pane.querySelector<HTMLElement>(
    '[data-translation-block="next-paragraph"]',
  )!;
  next.getBoundingClientRect = () =>
    new DOMRect(40, 600 - pane.scrollTop, 520, 100);
  for (const top of [0, 2]) {
    await act(async () => {
      pane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 2 }));
      pane.scrollTop = top;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await new Promise(requestAnimationFrame);
    });
    expect(adapter.followBlock).toHaveBeenLastCalledWith(
      {
        blockId: "p1-b1",
        fraction: 1,
        gap: { nextBlockId: "next-paragraph", fraction: (100 + top) / 400 },
      },
      { smooth: false },
    );
  }
});

it("keeps translated following continuous when the original center crosses a paragraph gap", async () => {
  await renderView(defaultTheme, [
    {
      id: "next-paragraph",
      page: 1,
      label: "text",
      text: "Next paragraph.",
      bounds: { x: 0.1, y: 0.8, width: 0.3, height: 0.1 },
    },
  ]);
  await click("流式对照");
  const { pane, block } = translationGeometry(100);
  block.getBoundingClientRect = () =>
    new DOMRect(40, 600 - pane.scrollTop, 520, 100);
  const next = pane.querySelector<HTMLElement>(
    '[data-translation-block="next-paragraph"]',
  )!;
  next.getBoundingClientRect = () =>
    new DOMRect(40, 1100 - pane.scrollTop, 520, 100);
  for (const fraction of [0.498, 0.502]) {
    await act(async () =>
      fixture.events!.readingAnchor?.({
        blockId: "p1-b1",
        fraction: 1,
        gap: { nextBlockId: "next-paragraph", fraction },
      }),
    );
    expect(pane.scrollTop).toBeCloseTo(400 + 400 * fraction);
  }
});

it("normalizes a hidden equation number gap against the full formula height", async () => {
  await renderView(defaultTheme, [
    {
      id: "tall-formula",
      page: 1,
      label: "display_formula",
      text: "x = y",
      bounds: { x: 0.1, y: 0.4, width: 0.2, height: 0.2 },
    },
    {
      id: "number",
      page: 1,
      label: "formula_number",
      text: "(1)",
      bounds: { x: 0.45, y: 0.48, width: 0.02, height: 0.02 },
    },
    {
      id: "following",
      page: 1,
      label: "text",
      text: "Following paragraph.",
      bounds: { x: 0.1, y: 0.8, width: 0.3, height: 0.1 },
    },
  ]);
  await click("流式对照");
  const { pane } = translationGeometry();
  const formula = pane.querySelector<HTMLElement>(
    '[data-translation-block="tall-formula"]',
  )!;
  formula.getBoundingClientRect = () =>
    new DOMRect(40, 600 - pane.scrollTop, 520, 200);
  const next = pane.querySelector<HTMLElement>(
    '[data-translation-block="following"]',
  )!;
  next.getBoundingClientRect = () =>
    new DOMRect(40, 820 - pane.scrollTop, 520, 100);
  await act(async () =>
    fixture.events!.readingAnchor?.({
      blockId: "tall-formula",
      fraction: 0.995,
    }),
  );
  expect(pane.scrollTop).toBeCloseTo(499);
  await act(async () =>
    fixture.events!.readingAnchor?.({
      blockId: "number",
      fraction: 1,
      gap: { nextBlockId: "following", fraction: (0.601 - 0.5) / 0.3 },
    }),
  );
  expect(pane.scrollTop).toBeCloseTo(500.1);
});

it("keeps synchronization active while dragging the translation scrollbar", async () => {
  await click("流式对照");
  const { pane } = translationGeometry();
  vi.mocked(adapter.followBlock!).mockClear();
  await act(async () => {
    pane.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    pane.scrollTop = 400;
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise(requestAnimationFrame);
  });
  expect(adapter.followBlock).toHaveBeenLastCalledWith(
    { blockId: "p1-b1", fraction: 0.5 },
    { smooth: false },
  );
});

it("follows the paired formula when the original scroll anchor lands on its hidden equation number", async () => {
  await renderView(defaultTheme, [
    {
      id: "formula",
      page: 1,
      label: "display_formula",
      text: "x = y",
      bounds: { x: 0.2, y: 0.4, width: 0.1, height: 0.1 },
    },
    {
      id: "number",
      page: 1,
      label: "formula_number",
      text: "(1)",
      bounds: { x: 0.45, y: 0.44, width: 0.02, height: 0.02 },
    },
    {
      id: "unpaired-number",
      page: 1,
      label: "formula_number",
      text: "(2)",
      bounds: { x: 0.45, y: 0.9, width: 0.02, height: 0.02 },
    },
  ]);
  await click("流式对照");
  const { pane } = translationGeometry();
  const formula = pane.querySelector<HTMLElement>(
    '[data-translation-block="formula"]',
  )!;
  formula.getBoundingClientRect = () =>
    new DOMRect(40, 1000 - pane.scrollTop, 520, 200);
  expect(pane.querySelector('[data-translation-block="number"]')).toBeNull();
  expect(
    pane.querySelector('[data-translation-block="unpaired-number"]'),
  ).not.toBeNull();
  for (const [fraction, top] of [
    [0, 780],
    [1, 820],
  ]) {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "number", fraction }),
    );
    expect(pane.scrollTop).toBeCloseTo(top);
  }
});

it("smoothly centers clicked translation blocks and follows their original without scroll feedback", async () => {
  await click("流式对照");
  const { pane, block } = translationGeometry();
  vi.useFakeTimers();
  try {
    await act(async () => block.click());
    expect(pane.scrollTop).toBe(0);
    expect(block.hasAttribute("data-focused")).toBe(true);
    expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
    const calls = vi.mocked(adapter.focusBlock!).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(pane.scrollTop).toBeGreaterThan(0);
    expect(pane.scrollTop).toBeLessThan(400);
    await act(async () => {
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(400);
    expect(block.hasAttribute("data-focused")).toBe(false);
    expect(adapter.focusBlock).toHaveBeenCalledTimes(calls);
    expect(adapter.followBlock).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
it("top-aligns tall translation blocks and cancels their motion when the user scrolls", async () => {
  await click("译文");
  const { pane, block } = translationGeometry(800);
  vi.useFakeTimers();
  try {
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(600);
    expect(adapter.followBlock).not.toHaveBeenCalled();
    pane.scrollTop = 0;
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    await act(async () =>
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 30 }),
      ),
    );
    pane.scrollTop = 75;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(75);
  } finally {
    vi.useRealTimers();
  }
});
it("does not treat drags, native selections or interactive controls as block navigation", async () => {
  await click("流式对照");
  const { pane, block } = translationGeometry();
  await act(async () => {
    block.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    block.dispatchEvent(
      new MouseEvent("pointerup", { bubbles: true, clientX: 40, clientY: 40 }),
    );
    block.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        clientX: 40,
        clientY: 40,
        detail: 1,
      }),
    );
  });
  const button = document.createElement("button");
  block.append(button);
  await act(async () => button.click());
  const range = document.createRange();
  range.selectNodeContents(block.querySelector("p")!);
  window.getSelection()!.addRange(range);
  await act(async () => block.click());
  expect(adapter.followBlock).not.toHaveBeenCalled();
  expect(pane.scrollTop).toBe(0);
});

it("replaces an unfinished click with an image focus and does not re-highlight on scroll", async () => {
  await renderView(defaultTheme, [
    {
      id: "p1-image",
      page: 1,
      label: "chart",
      text: "",
      image: "figure.png",
      bounds: { x: 0.55, y: 0.4, width: 0.3, height: 0.2 },
    },
  ]);
  await click("流式对照");
  const { pane, block } = translationGeometry();
  const image = pane.querySelector<HTMLElement>(
    '[data-translation-block="p1-image"]',
  )!;
  image.getBoundingClientRect = () =>
    new DOMRect(40, 1000 - pane.scrollTop, 520, 200);
  vi.useFakeTimers();
  try {
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    const before = pane.scrollTop;
    await act(async () => image.querySelector("img")!.click());
    expect(pane.scrollTop).toBe(before);
    expect(block.hasAttribute("data-focused")).toBe(false);
    expect(image.hasAttribute("data-focused")).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(800);
    expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-image", "parallel");
    await act(async () => {
      host
        .querySelector(".translation-source")!
        .dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 1 }));
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 });
    });
    expect(block.hasAttribute("data-focused")).toBe(false);
    expect(image.hasAttribute("data-focused")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("does not focus during manual scrolling and cancels keyboard focus when the pane closes", async () => {
  await click("译文");
  const { pane, block } = translationGeometry();
  vi.useFakeTimers();
  try {
    await act(async () => {
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 30 }),
      );
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(block.hasAttribute("data-focused")).toBe(false);
    await act(async () =>
      block.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    expect(pane.scrollTop).toBeGreaterThan(0);
    const top = pane.scrollTop;
    await click("原页");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(pane.scrollTop).toBe(top);
    expect(host.querySelector(".translation-document")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("centers both panels from a source click and recalculates a focused translation after resizing", async () => {
  await click("流式对照");
  const { pane, block } = translationGeometry(800);
  let width = 600,
    height = 600,
    blockHeight = 800;
  Object.defineProperties(pane, {
    clientWidth: { get: () => width, configurable: true },
    clientHeight: { get: () => height, configurable: true },
    scrollWidth: { value: 1600, configurable: true },
  });
  pane.getBoundingClientRect = () => new DOMRect(50, 20, width, height);
  block.getBoundingClientRect = () =>
    new DOMRect(150 - pane.scrollLeft, 620 - pane.scrollTop, 400, blockHeight);
  const sourceBlock = {
    id: "p1-b1",
    page: 1,
    bounds: { x: 0.1, y: 0.2, width: 0.4, height: 0.1 },
  } as PDFBlock;
  vi.useFakeTimers();
  try {
    await act(async () => fixture.events!.blockFocus?.(sourceBlock));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(600); // tall translation top, independent of short original
    expect(adapter.focusBlock).toHaveBeenLastCalledWith("p1-b1", "parallel");
    await act(async () => {
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 });
      pane.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(pane.scrollTop).toBe(600); // late programmatic events cannot recenter it
    width = 400;
    height = 500;
    blockHeight = 200;
    await act(async () => block.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pane.scrollTop).toBe(450);
    expect(pane.scrollLeft).toBe(100);
    expect(adapter.focusBlock).toHaveBeenCalledTimes(2);
    expect(adapter.followBlock).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "centers the current block after the translation pane expands instead of scrolling to the bottom (reduced motion: %s)",
  async (reduced) => {
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    await renderView(defaultTheme, [
      {
        id: "p1-b2",
        page: 1,
        label: "text",
        text: "Middle paragraph.",
        bounds: { x: 0.1, y: 0.55, width: 0.3, height: 0.1 },
      },
    ]);
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b2", fraction: 0.5 }),
    );
    // The resizable pane starts collapsed. Text wraps until its new width commits.
    let expanded = false,
      top = 0;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("translation-document"))
          return new DOMRect(600, 0, expanded ? 600 : 0, 600);
        if (this.dataset.translationBlock)
          return new DOMRect(
            640,
            (this.dataset.translationBlock === "p1-b2"
              ? expanded
                ? 1000
                : 6000
              : 300) - top,
            expanded ? 520 : 1,
            expanded ? 200 : 5700,
          );
        return originalRect.call(this);
      });
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => (expanded ? 600 : 0));
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(() => (expanded ? 2400 : 12000));
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "get")
      .mockImplementation(() => top);
    const setScroll = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "set")
      .mockImplementation((value) => {
        top = Math.max(0, Math.min(value, expanded ? 1800 : 11400));
      });
    vi.useFakeTimers();
    try {
      await click("流式对照");
      expanded = true;
      await act(async () =>
        fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0 }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(adapter.followBlock).toHaveBeenCalledWith(
        { blockId: "p1-b2", fraction: 0.5 },
        { smooth: false },
      );
      expect(top).toBe(800);
      expect(adapter.focusBlock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      for (const spy of [rect, height, width, scrollHeight, scroll, setScroll])
        spy.mockRestore();
    }
  },
);

it.each(["mode", "wheel"])(
  "cancels queued mode centering on fresh %s input",
  async (action) => {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    vi.useFakeTimers();
    try {
      await click("流式对照");
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      if (action === "mode") await click("原页");
      else
        await act(async () =>
          host
            .querySelector(".translation-source")!
            .dispatchEvent(
              new WheelEvent("wheel", { bubbles: true, deltaY: 50 }),
            ),
        );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      expect(adapter.followBlock).not.toHaveBeenCalledWith(
        expect.anything(),
        { smooth: false },
      );
    } finally {
      vi.useRealTimers();
    }
  },
);

it("disables source following and smoothly resynchronizes from the source when enabled", async () => {
  await click("流式对照");
  const { pane } = translationGeometry();
  await click("同步滚动");
  await act(async () =>
    fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
  );
  expect(pane.scrollTop).toBe(0);
  vi.useFakeTimers();
  try {
    await click("同步滚动");
    expect(pane.scrollTop).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(96);
    });
    expect(pane.scrollTop).toBeGreaterThan(0);
    expect(pane.scrollTop).toBeLessThan(400);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(pane.scrollTop).toBe(400);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the source page fixed when navigating the focused translation while paused", async () => {
  await renderView(
    defaultTheme,
    [
      {
        id: "p2-b1",
        page: 2,
        text: "Next page.",
        label: "text",
        bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 },
      },
    ],
    [],
    undefined,
    "doc",
    "",
    {
      pageNavigation: (
        <button onClick={() => void fixture.ready!.next()}>下一页</button>
      ),
    },
  );
  await click("流式对照");
  const { pane } = translationGeometry();
  const next = pane.querySelector<HTMLElement>(
    '[data-translation-block="p2-b1"]',
  )!;
  next.getBoundingClientRect = () =>
    new DOMRect(40, 1100 - pane.scrollTop, 520, 200);
  await click("同步滚动");
  await act(async () => pane.focus());
  vi.mocked(adapter.goTo).mockClear();
  const nextButton = host.querySelector<HTMLButtonElement>(
    ".pdf-page-navigation button",
  )!;
  await act(async () => {
    nextButton.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    nextButton.focus();
    nextButton.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    nextButton.click();
  });
  expect(adapter.goTo).not.toHaveBeenCalled();
  expect(fixture.ready!.getLocation()).toMatchObject({ type: "pdf", page: 2 });
  expect(pane.scrollTop).toBe(800);
  const source = host.querySelector<HTMLElement>(".translation-source")!;
  events.location.mockClear();
  await act(async () =>
    source.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })),
  );
  expect(events.location).toHaveBeenLastCalledWith({ type: "pdf", page: 1 }, 0.5);
});

it("steps past a page with no flow translation blocks in both directions", async () => {
  await renderView(defaultTheme, [
    {
      id: "p3-b1",
      page: 3,
      text: "Later page.",
      label: "text",
      bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 },
    },
  ]);
  await click("流式对照");
  const { pane } = translationGeometry();
  const next = pane.querySelector<HTMLElement>(
    '[data-translation-block="p3-b1"]',
  )!;
  next.getBoundingClientRect = () =>
    new DOMRect(40, 1100 - pane.scrollTop, 520, 200);
  await click("同步滚动");
  await act(async () => pane.focus());
  await act(async () => fixture.ready!.next());
  expect(fixture.ready!.getLocation()).toMatchObject({ type: "pdf", page: 3 });
  await act(async () => fixture.ready!.previous());
  expect(fixture.ready!.getLocation()).toMatchObject({ type: "pdf", page: 1 });
});

it("reports an explicit page jump with no flow content in the paused translation", async () => {
  await click("流式对照");
  const { pane } = translationGeometry();
  await click("同步滚动");
  await act(async () => pane.focus());
  await act(async () => {
    await expect(
      fixture.ready!.goTo({ type: "pdf", page: 2 }),
    ).rejects.toThrow("第 2 页");
  });
  expect(fixture.ready!.getLocation()).toMatchObject({ type: "pdf", page: 1 });
});

it("disables translation following and resynchronizes from the last manually scrolled translation", async () => {
  await click("流式对照");
  const { pane } = translationGeometry();
  await click("同步滚动");
  vi.mocked(adapter.followBlock!).mockClear();
  vi.useFakeTimers();
  try {
    await act(async () => {
      pane.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, deltaY: 100 }),
      );
      pane.scrollTop = 400;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(adapter.followBlock).not.toHaveBeenCalled();
    await click("同步滚动");
    expect(adapter.followBlock).toHaveBeenLastCalledWith({
      blockId: "p1-b1",
      fraction: 0.5,
    });
    expect(pane.scrollTop).toBe(400);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["原页", "流式对照"])(
  "keeps annotation and search focus available with sync disabled in %s",
  async (mode) => {
    await click("流式对照");
    await click("同步滚动");
    if (mode === "原页") await click(mode);
    vi.mocked(adapter.focusBlock!).mockClear();
    await act(async () => {
      void fixture.ready!.focusLocation?.({
        type: "pdf",
        page: 1,
        x: 0.1,
        y: 0.2,
      });
    });
    expect(adapter.focusBlock).toHaveBeenLastCalledWith(
      "p1-b1",
      mode === "原页" ? "source" : "parallel",
    );
    expect(
      host
        .querySelector('[aria-label="同步滚动"]')
        ?.getAttribute("aria-pressed"),
    ).toBe(mode === "原页" ? undefined : "false");
  },
);

it("focuses the image from a translated figure reference even with sync disabled", async () => {
  fixture.translations[0].sentences[0].target = "如图三";
  await renderView(defaultTheme, [
    {
      id: "figure-3",
      page: 2,
      label: "image",
      text: "",
      caption: "Figure 3. Result",
      image: "figure.png",
      bounds: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
    },
  ]);
  await click("流式对照");
  await click("同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () =>
    host.querySelector<HTMLAnchorElement>('a[href="#figure"]')!.click(),
  );
  expect(adapter.focusBlock).toHaveBeenCalledExactlyOnceWith(
    "figure-3",
    "parallel",
  );
  expect(adapter.goTo).not.toHaveBeenCalled();
});

it("paints search and annotation jump feedback after focusing the source", async () => {
  const location = {
    type: "pdf" as const,
    page: 1,
    x: 0.1,
    y: 0.2,
    quote: "target",
  };
  vi.mocked(adapter.flashReference!).mockClear();
  await act(async () => {
    await fixture.ready!.focusLocation?.(location);
  });
  expect(adapter.flashReference).toHaveBeenCalledWith(location, "target");
});

it("paints a jump target on an unparsed page after page navigation", async () => {
  const location = { type: "pdf" as const, page: 2, quote: "unparsed target" };
  vi.mocked(adapter.flashReference!).mockClear();
  await act(async () => {
    await fixture.ready!.focusLocation?.(location);
  });
  expect(adapter.goTo).toHaveBeenCalledWith(location);
  expect(adapter.flashReference).toHaveBeenCalledWith(
    location,
    "unparsed target",
  );
});

it.each(["left", "right"] as const)(
  "refocuses the viewport center once after the %s sidebar closes",
  async (closed) => {
    await click("流式对照");
    vi.mocked(adapter.focusBlock!).mockClear();
    const extra: PDFBlock[] = [
      {
        id: "p1-center",
        page: 1,
        label: "text",
        text: "Center",
        bounds: { x: 0.1, y: 0.55, width: 0.3, height: 0.1 },
      },
    ];
    await renderView(defaultTheme, extra);
    // A stale reading anchor must not win over the actual viewport center.
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    const source = document.createElement("div");
    source.className = "pdf-container";
    source.innerHTML = '<div class="page" data-page-number="1"></div>';
    host.querySelector(".translation-source")!.append(source);
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 300, 600, 600),
    );
    vi.spyOn(
      source.firstElementChild!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 600, 1000));
    vi.useFakeTimers();
    try {
      host.setAttribute("data-toggling", "");
      await renderView(defaultTheme, extra, [], {
        left: closed !== "left",
        right: closed !== "right",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      host.removeAttribute("data-toggling");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(adapter.focusBlock).toHaveBeenCalledExactlyOnceWith(
        "p1-center",
        "parallel",
      );
      await renderView(defaultTheme, extra);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(adapter.focusBlock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["wheel", "mode", "reopen"])(
  "cancels sidebar refocus after %s",
  async (action) => {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    const source = document.createElement("div");
    source.className = "pdf-container";
    source.innerHTML = '<div class="page" data-page-number="1"></div>';
    host.querySelector(".translation-source")!.append(source);
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 600, 600),
    );
    vi.spyOn(
      source.firstElementChild!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 0, 600, 1000));
    vi.useFakeTimers();
    try {
      await renderView(defaultTheme, [], [], { left: false, right: true });
      if (action === "wheel")
        await act(async () =>
          host
            .querySelector(".translation-source")!
            .dispatchEvent(
              new WheelEvent("wheel", { bubbles: true, deltaY: 50 }),
            ),
        );
      if (action === "mode") await click("译文");
      if (action === "reopen") await renderView();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["left", "right"] as const)(
  "keeps an unparsed page in place when the %s sidebar closes",
  async (closed) => {
    await act(async () =>
      fixture.events!.readingAnchor?.({ blockId: "p1-b1", fraction: 0.5 }),
    );
    const source = document.createElement("div");
    source.className = "pdf-container";
    source.innerHTML =
      '<div class="page" data-page-number="1"></div><div class="page" data-page-number="2"></div>';
    host.querySelector(".translation-source")!.append(source);
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 600, 600),
    );
    vi.spyOn(
      source.firstElementChild!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, -1000, 600, 1000));
    vi.mocked(adapter.focusBlock!).mockClear();
    vi.mocked(adapter.goTo).mockClear();
    vi.useFakeTimers();
    try {
      await renderView(defaultTheme, [], [], {
        left: closed !== "left",
        right: closed !== "right",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(adapter.focusBlock).not.toHaveBeenCalled();
      expect(adapter.goTo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("strips legacy cross-side links when preparing a mark without losing its position", async () => {
  const location = {
    type: "pdf" as const,
    page: 1,
    rects: [{ x: 0.1, y: 0.25, width: 0.2, height: 0.02 }],
    sentenceLink: { origin: "source" as const, parts: [] },
  };
  const prepared = await fixture.ready!.prepareAnnotation!({
    text: "Second",
    location,
  });
  expect(prepared.location.sentenceLink).toBeUndefined();
  expect(prepared.location).toEqual({
    type: "pdf",
    page: 1,
    rects: location.rects,
  });
  await click("流式对照");
  await click("同步滚动");
  vi.mocked(adapter.focusBlock!).mockClear();
  await act(async () => fixture.ready!.focusLocation!(prepared.location));
  expect(adapter.focusBlock).toHaveBeenCalledExactlyOnceWith(
    "p1-b1",
    "parallel",
  );
});
