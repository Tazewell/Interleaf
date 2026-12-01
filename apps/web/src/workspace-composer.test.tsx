// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defaultTheme,
  type DocumentLocation,
  type Message,
  type Annotation,
  type NativeAIConfig,
  type PDFBlock,
  type ReaderAdapter,
  type ReaderEvents,
  type SearchResult,
} from "@interleaf/core";
import { TooltipProvider } from "@interleaf/ui/components/tooltip";
import { Workspace } from "./Workspace";
import { ChatSession, type ChatInput } from "./chat/chat-session";
import { paper } from "./papers/fixtures";
import { api } from "@interleaf/api";
import { useReaderStore } from "./store";
import { scheduleProgress } from "./progress";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("@interleaf/api", () => ({
  api: {
    aiConfig: vi.fn(async () => config),
    annotations: vi.fn(async () => []),
    messages: vi.fn(async () => []),
    chatSessions: vi.fn(async () => [
      { id: "conversation", documentId: doc.id, title: "默认会话" },
    ]),
    blocks: vi.fn(async () => []),
    translations: vi.fn(async () => []),
    uploadChatImage: vi.fn(),
    translateSelection: vi.fn(async () => ({ text: "便携译文" })),
    annotate: vi.fn(
      async (
        documentId: string,
        input: Omit<Annotation, "id" | "documentId" | "createdAt">,
      ) => ({ ...input, documentId, id: "selection-mark", createdAt: "" }),
    ),
  },
  blockImageURL: (_documentId: string, blockId: string) =>
    `/images/${blockId}.png`,
  publicationURL: vi.fn(),
}));
vi.mock("./progress", () => ({
  scheduleProgress: vi.fn(),
  flushProgress: vi.fn(async () => {}),
}));
vi.mock("./chat/session-registry", () => ({ getChatSession: () => session }));
vi.mock("./ModelSelector", () => ({ ModelSelector: () => null }));
vi.mock("./chat/AssistantPanel", () => ({
  AssistantPanel: ({
    empty,
    references,
  }: {
    empty: ReactNode;
    references: (message: Message) => ReactNode;
  }) =>
    showChatEmpty
      ? empty
      : history.map((message) => (
          <div key={message.id}>{references(message)}</div>
        )),
}));
vi.mock("./NotesPanel", () => ({ NotesPanel: () => <p>批注列表</p> }));
vi.mock("./DocumentOverview", () => ({ DocumentOverviewDialog: () => null }));
vi.mock("./ProcessingUsage", () => ({ ProcessingUsageDialog: () => null }));
vi.mock("./translation/PDFReadingView", async () => {
  const { useEffect } = await import("react");
  const { BlockActions } = await import("./BlockActions");
  return {
    PDFReadingView: ({
      events,
      onReady,
      onAdapterDetached,
      pageNavigation,
    }: {
      events: ReaderEvents;
      onReady: (adapter: ReaderAdapter, toc: []) => void;
      onAdapterDetached?: () => void;
      pageNavigation?: ReactNode;
    }) => {
      readerEvents = events;
      readerReady = onReady;
      readerDetached = () => onAdapterDetached?.();
      readerRenders++;
      useEffect(() => onReady(adapter, []), []);
      return (
        <>
          {pageNavigation}
          <BlockActions block={paragraph} onAction={events.blockAction!} />
          <BlockActions block={figure} onAction={events.blockAction!} />
        </>
      );
    },
  };
});
vi.mock("./translation/EPUBReadingView", async () => {
  const view = await import("./translation/PDFReadingView");
  return { EPUBReadingView: view.PDFReadingView };
});
vi.mock("@interleaf/ui/components/resizable", async () => {
  const { useRef } = await import("react");
  const Panel = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    ResizablePanel: Panel,
    ResizablePanelGroup: Panel,
    ResizableHandle: () => null,
    usePanelRef: () => useRef(null),
  };
});

const config: NativeAIConfig = {
  version: 2,
  connection: {
    protocol: "openai",
    url: "https://example.test/v1",
    hasKey: true,
  },
  models: { chat: "model" },
  efforts: {},
  apiModels: [],
};
const doc = paper({ id: "composer-doc" });
const paragraph: PDFBlock = {
  id: "paragraph",
  page: 2,
  label: "text",
  text: "Separate temporal and spatial information.",
  bounds: { x: 0.1, y: 0.2, width: 0.7, height: 0.1 },
};
const figure: PDFBlock = {
  id: "figure",
  page: 3,
  label: "image",
  text: "",
  caption: "Figure 1: model overview",
  bounds: { x: 0.1, y: 0.3, width: 0.7, height: 0.4 },
  image: "figure.png",
};
let readerEvents: ReaderEvents;
let readerReady: (reader: ReaderAdapter, toc: []) => void;
let readerDetached: () => void;
let readerRenders = 0;
const adapter = {
  getLocation: () => ({ type: "pdf", page: 2 }),
  getContext: async () => "Page context",
  clearSelection: vi.fn(() => readerEvents.selection(null)),
} as unknown as ReaderAdapter;
let root: Root, host: HTMLDivElement, session: ChatSession;
let history: Message[];
let requests: ChatInput[];
let finishAnswer: (() => void) | undefined;
let deferAnswer: boolean;
let showChatEmpty: boolean;
let restoreAnimations: () => void;
const openSettings = vi.fn();
function Harness({
  document = doc,
  backLabel,
  onBack = () => {},
}: { document?: typeof doc; backLabel?: string; onBack?: () => void } = {}) {
  const theme = useReaderStore((state) => state.theme);
  return (
    <TooltipProvider>
      <Workspace
        document={document}
        theme={theme}
        onBack={onBack}
        backLabel={backLabel}
        onSettings={openSettings}
      />
    </TooltipProvider>
  );
}
const input = () =>
  host.querySelector<HTMLTextAreaElement>('textarea[aria-label="向 AI 提问"]')!;
const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const uploadId = "upload-0123456789abcdef0123456789abcdef";
function paste(files: File[], itemsOnly = false) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: itemsOnly ? [] : files,
      items: itemsOnly ? files.map((file) => ({ getAsFile: () => file })) : [],
      types: files.length ? ["Files"] : ["text/plain"],
    },
  });
  input().dispatchEvent(event);
  return event.defaultPrevented;
}

function chooseFiles(picker: HTMLInputElement, files: File[]) {
  Object.defineProperty(picker, "files", { configurable: true, value: files });
  picker.dispatchEvent(new Event("change", { bubbles: true }));
}

async function click(label: string) {
  await act(async () => {
    button(label).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function type(question: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(input(), question);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  readerRenders = 0;
  useReaderStore.setState({ theme: { ...defaultTheme } });
  vi.mocked(api.uploadChatImage).mockReset();
  vi.mocked(api.translateSelection)
    .mockReset()
    .mockResolvedValue({ text: "便携译文" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const animations = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getAnimations",
  );
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  restoreAnimations = () => {
    if (animations)
      Object.defineProperty(Element.prototype, "getAnimations", animations);
    else Reflect.deleteProperty(Element.prototype, "getAnimations");
  };
  history = [];
  requests = [];
  deferAnswer = false;
  showChatEmpty = false;
  finishAnswer = undefined;
  session = new ChatSession(
    doc.id,
    {
      messages: async () => history,
      stream: async (_, request, _signal, emit) => {
        requests.push(request);
        if (deferAnswer)
          await new Promise<void>((resolve) => {
            finishAnswer = resolve;
          });
        history = [
          {
            id: request.userMessageId!,
            documentId: doc.id,
            role: "user",
            content: request.prompt,
            createdAt: "",
          },
          {
            id: "answer",
            documentId: doc.id,
            role: "assistant",
            content: "An answer",
            createdAt: "",
          },
        ];
        emit({ event: "delta", data: { text: "An answer" } });
        emit({ event: "done", data: { ok: true } });
      },
    },
    "conversation",
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness />));
});

it("keeps PDF scrolling out of the reading tree while saving the latest precise position", async () => {
  await act(async () =>
    readerEvents.location({ type: "pdf", page: 2, x: 0.1, y: 0.1 }, 0.2),
  );
  const renders = readerRenders;
  vi.mocked(scheduleProgress).mockClear();
  for (const y of [0.2, 0.3, 0.4, 0.5]) {
    await act(async () =>
      readerEvents.location({ type: "pdf", page: 2, x: 0.1, y }, y),
    );
  }
  expect(readerRenders).toBe(renders);
  expect(scheduleProgress).toHaveBeenCalledTimes(4);
  expect(scheduleProgress).toHaveBeenLastCalledWith(
    doc.id,
    { progress: { type: "pdf", page: 2, x: 0.1, y: 0.5 }, percentage: 0.5 },
    expect.any(Function),
  );
  await click("更多阅读操作");
  const bookmark = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((item) => item.textContent?.includes("添加书签"))!;
  await act(async () => bookmark.click());
  expect(api.annotate).toHaveBeenLastCalledWith(
    doc.id,
    expect.objectContaining({
      kind: "bookmark",
      location: { type: "pdf", page: 2, x: 0.1, y: 0.5 },
    }),
  );
});

it("updates the PDF page controls when scrolling crosses pages", async () => {
  await act(async () =>
    readerEvents.location({ type: "pdf", page: 2, y: 0.8 }, 0.2),
  );
  const renders = readerRenders;
  await act(async () =>
    readerEvents.location({ type: "pdf", page: 3, y: 0.1 }, 0.3),
  );
  expect(readerRenders).toBeGreaterThan(renders);
  const afterPage = readerRenders;
  await act(async () =>
    readerEvents.location({ type: "pdf", page: 3, y: 0.2 }, 0.31),
  );
  expect(readerRenders).toBe(afterPage);
  await act(async () =>
    readerEvents.location({ type: "pdf", page: 2, y: 0.9 }, 0.29),
  );
  expect(readerRenders).toBeGreaterThan(afterPage);
});

const citedPage = { type: "pdf" as const, page: 2 };
async function visitPageReference(reader: ReaderAdapter) {
  history = [
    {
      id: "citation",
      documentId: doc.id,
      role: "user",
      content: "Please explain this passage",
      references: [{ text: "Original passage", location: citedPage }],
      createdAt: "",
    },
  ];
  await act(async () => readerReady(reader, []));
  await act(async () =>
    host.querySelector<HTMLButtonElement>(".reference-card")!.click(),
  );
}
const returnButton = () =>
  [...host.querySelectorAll("button")].find((el) =>
    el.textContent?.includes("返回阅读位置"),
  );

it.each([true, false])(
  "returns to the single translation's exact reading position after opening the original (block found: %s)",
  async (focused) => {
    const origin = { type: "pdf" as const, page: 7, x: 0.13, y: 0.67 };
    let position: DocumentLocation = origin;
    const original = {
      ...adapter,
      getLocation: () => position,
      goTo: async (location: DocumentLocation) => {
        position = location;
      },
      flashReference: vi.fn(),
    };
    let finishSwitch!: () => void;
    await visitPageReference({
      ...adapter,
      getLocation: () => origin,
      goTo: async () => {},
      focusReference: (target) =>
        new Promise<boolean>((resolve) => {
          readerDetached();
          finishSwitch = () => {
            readerReady(original, []);
            if (focused) position = target;
            resolve(focused);
          };
        }),
    });
    await act(async () => finishSwitch());
    expect(position).toEqual(citedPage);
    expect(original.flashReference).toHaveBeenCalledExactlyOnceWith(
      citedPage,
      "Original passage",
    );
    expect(returnButton()).toBeDefined();
    await act(async () => returnButton()!.click());
    expect(position).toEqual(origin);
    expect(returnButton()).toBeUndefined();
  },
);

it("ignores a citation from the previous document when focusing finishes late", async () => {
  let finish!: (found: boolean) => void;
  const staleGo = vi.fn(async () => {});
  await visitPageReference({
    ...adapter,
    goTo: staleGo,
    focusReference: () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  });
  const nextGo = vi.fn(async () => {});
  await act(async () =>
    root.render(<Harness document={paper({ id: "next-document" })} />),
  );
  await act(async () => readerReady({ ...adapter, goTo: nextGo }, []));
  await act(async () => finish(false));
  expect(staleGo).not.toHaveBeenCalled();
  expect(nextGo).not.toHaveBeenCalled();
  expect(returnButton()).toBeUndefined();
});

it.each([false, true])(
  "drops existing and pending source search hits when the displayed reader changes (loading: %s)",
  async (loading) => {
    const source: SearchResult = {
      id: "source",
      side: "source",
      excerpt: "Shared original passage",
      location: {
        ...citedPage,
        x: 0.6,
        y: 0.3,
        quote: "Shared",
        quoteContext: { text: "Shared original passage", start: 0 },
      },
    };
    let finish!: (hits: SearchResult[]) => void;
    const searchSource = vi
      .fn<ReaderAdapter["search"]>()
      .mockResolvedValueOnce([source])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    await act(async () =>
      readerReady({ ...adapter, search: searchSource }, []),
    );
    await click("搜索文档内容");
    const searchInput = host.querySelector<HTMLInputElement>(
      'input[aria-label="搜索文档"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(searchInput, "Shared");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => searchInput.form!.requestSubmit());
    expect(host.querySelector(".search-result")?.textContent).toContain(
      source.excerpt,
    );
    await act(async () => searchInput.form!.requestSubmit());
    const displayed: SearchResult = {
      id: "display",
      excerpt: "Shared 译文",
      location: { type: "pdf", page: 7, quote: "Shared" },
    };
    const go = vi.fn(async () => {});
    const showTranslation = () =>
      act(async () =>
        readerReady(
          {
            ...adapter,
            search: async (text) => (text === "Shared" ? [displayed] : []),
            goTo: go,
          },
          [],
        ),
      );
    if (loading) {
      await act(async () => readerDetached());
      expect(button("搜索").disabled).toBe(true);
    } else await showTranslation();
    expect(host.textContent).not.toContain(source.excerpt);
    await act(async () => finish([source]));
    expect(host.textContent).not.toContain(source.excerpt);
    if (loading) await showTranslation();
    expect(searchInput.value).toBe("Shared");
    await click("搜索");
    const hit = host.querySelector<HTMLButtonElement>(".search-result")!;
    expect(hit.textContent).toContain(displayed.excerpt);
    await act(async () => hit.click());
    expect(go).toHaveBeenCalledExactlyOnceWith(displayed.location);
  },
);
afterEach(async () => {
  finishAnswer?.();
  await act(async () => root.unmount());
  session.dispose();
  host.remove();
  document.body.innerHTML = "";
  restoreAnimations();
  vi.unstubAllGlobals();
});

const selectedPassage = {
  text: "Selected passage",
  context: { before: "Before", after: "After" },
  location: { type: "pdf" as const, page: 2 },
  anchor: { x: 100, top: 80, bottom: 100 },
};
const settleSelection = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
it("keeps selection translation manual when disabled and shows it below actions without sending chat", async () => {
  await act(async () =>
    useReaderStore.getState().setTheme({ autoTranslateSelection: false }),
  );
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  expect(api.translateSelection).not.toHaveBeenCalled();
  await click("划词翻译");
  expect(api.translateSelection).toHaveBeenCalledExactlyOnceWith(
    selectedPassage,
    expect.any(AbortSignal),
  );
  expect(
    host.querySelector(".selection-surface [data-selection-translation]")
      ?.textContent,
  ).toContain("便携译文");
  expect(adapter.clearSelection).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
});
it("automatically translates settled selected text by default", async () => {
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  expect(api.translateSelection).toHaveBeenCalledExactlyOnceWith(
    selectedPassage,
    expect.any(AbortSignal),
  );
  expect(host.textContent).toContain("便携译文");
  expect(requests).toEqual([]);
});
it("cancels the automatic debounce when the preference is disabled", async () => {
  await act(async () =>
    useReaderStore.getState().setTheme({ autoTranslateSelection: true }),
  );
  await act(async () => readerEvents.selection(selectedPassage));
  await act(async () =>
    useReaderStore.getState().setTheme({ autoTranslateSelection: false }),
  );
  await settleSelection();
  expect(api.translateSelection).not.toHaveBeenCalled();
  expect(host.querySelector("[data-selection-translation]")).toBeNull();
});
it("enables automatic translation from the selected-text menu and preserves its selected source", async () => {
  await act(async () =>
    useReaderStore.getState().setTheme({ autoTranslateSelection: false }),
  );
  await act(async () => readerEvents.selection(selectedPassage));
  await click("更多文字操作");
  const automatic = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
  ].find((item) => item.textContent?.includes("自动划词翻译"));
  expect(automatic).toBeDefined();
  await act(async () => {
    automatic!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(useReaderStore.getState().theme.autoTranslateSelection).toBe(true);
  await settleSelection();
  expect(api.translateSelection).toHaveBeenCalledExactlyOnceWith(
    selectedPassage,
    expect.any(AbortSignal),
  );
});
it("does not restart translation for an equivalent selection or a moved viewport anchor", async () => {
  await act(async () =>
    useReaderStore.getState().setTheme({ autoTranslateSelection: true }),
  );
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  await act(async () =>
    readerEvents.selection({
      ...selectedPassage,
      anchor: { x: 120, top: 90, bottom: 110 },
    }),
  );
  await settleSelection();
  expect(api.translateSelection).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("便携译文");
});
it("keeps the source snapshot for quoting after interacting inside its translation card", async () => {
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  const card = host.querySelector("[data-selection-translation]")!;
  expect(card).not.toBeNull();
  await act(async () => {
    card.querySelector<HTMLButtonElement>("button")!.focus();
    readerEvents.selection(null);
  });
  expect(host.querySelector("[data-selection-translation]")).not.toBeNull();
  await click("引用到 AI 对话");
  expect(host.querySelector(".quote-chips")?.textContent).toContain(
    selectedPassage.text,
  );
  expect(host.querySelector("[data-selection-translation]")).toBeNull();
  expect(api.translateSelection).toHaveBeenCalledTimes(1);
});
it("aborts an inline request when the engine clears selection outside the card", async () => {
  vi.mocked(api.translateSelection).mockImplementation(
    () => new Promise(() => {}),
  );
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  const signal = vi.mocked(api.translateSelection).mock.calls[0][1];
  await act(async () => readerEvents.selection(null));
  expect(signal.aborted).toBe(true);
  expect(host.querySelector("[data-selection-translation]")).toBeNull();
});
it("highlights the original source after card interaction and closes the translation", async () => {
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  const card = host.querySelector("[data-selection-translation]")!;
  await act(async () => {
    card.querySelector<HTMLButtonElement>("button")!.focus();
    readerEvents.selection(null);
  });
  await click("高亮");
  expect(api.annotate).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    expect.objectContaining({
      kind: "highlight",
      quote: selectedPassage.text,
      location: selectedPassage.location,
    }),
  );
  expect(host.querySelector("[data-selection-translation]")).toBeNull();
});
it("keeps translation through repeated progress at the same reading location and closes on navigation", async () => {
  await act(async () => readerEvents.location({ type: "pdf", page: 2 }, 0.2));
  await act(async () => readerEvents.selection(selectedPassage));
  await settleSelection();
  await act(async () => readerEvents.location({ type: "pdf", page: 2 }, 0.2));
  expect(host.querySelector("[data-selection-translation]")).not.toBeNull();
  await act(async () => {
    readerEvents.selection(null);
    readerEvents.location({ type: "pdf", page: 3 }, 0.3);
  });
  expect(host.querySelector("[data-selection-translation]")).toBeNull();
  expect(
    host.querySelector('[role="toolbar"][aria-label="选中文字操作"]'),
  ).toBeNull();
});
it("keeps EPUB translated selection when its captured reading location follows in the same event", async () => {
  const book = {
    ...doc,
    type: "epub" as const,
    library: "books" as const,
    progress: {
      type: "epub" as const,
      href: "chapter.xhtml",
      start: 0,
      end: 0,
    },
  };
  await act(async () => {
    root.render(<Harness key="epub-document" document={book} />);
    useReaderStore.getState().setTheme({ autoTranslateSelection: true });
  });
  const excerpt = {
    ...selectedPassage,
    location: {
      type: "epub" as const,
      href: "chapter.xhtml",
      start: 4,
      end: 20,
      translation: {
        blockId: "paragraph",
        sourceHash: "hash",
        sentenceIndexes: [0],
        start: 0,
        end: 16,
      },
    },
  };
  await act(async () => {
    readerEvents.selection(excerpt);
    readerEvents.location(excerpt.location, 0.25);
  });
  await settleSelection();
  expect(api.translateSelection).toHaveBeenCalledExactlyOnceWith(
    excerpt,
    expect.any(AbortSignal),
  );
  expect(
    host.querySelector("[data-selection-translation]")?.textContent,
  ).toContain("便携译文");
});

it("quotes a paragraph without sending or replacing the reader's question", async () => {
  await type("Why separate these two kinds of information?");
  await act(async () =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.startsWith("批注"))!
      .click(),
  );
  await click("引用此段到 AI 对话");
  expect(requests).toHaveLength(0);
  expect(input().value).toBe("Why separate these two kinds of information?");
  expect(host.querySelector(".quote-chips")?.textContent).toContain(
    "Separate temporal and spatial information.",
  );
  expect(document.activeElement === input()).toBe(true);
  await click("发送问题");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    prompt: "Why separate these two kinds of information?",
    references: [
      {
        text: "Separate temporal and spatial information.",
        location: {
          type: "pdf",
          page: 2,
          quote: "Separate temporal and spatial information.",
          rects: [{ x: 0.1, y: 0.2, width: 0.7, height: 0.1 }],
        },
        kind: "selection",
      },
    ],
  });
});

it("stages a figure until the reader explicitly sends a question", async () => {
  await click("引用图片到 AI 对话");
  expect(requests).toHaveLength(0);
  expect(input().value).toBe("");
  expect(host.querySelectorAll(".chat-compose .image-attachment")).toHaveLength(
    1,
  );
  expect(button("发送问题").disabled).toBe(true);
  await act(async () =>
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  expect(requests).toHaveLength(0);
  await type("What does the arrow mean?");
  await click("发送问题");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    prompt: "What does the arrow mean?",
    attachments: [
      {
        id: "figure",
        page: 3,
        label: "image",
        caption: "Figure 1: model overview",
      },
    ],
  });
});

it("pastes an image into the draft and holds submission until its upload completes", async () => {
  const file = new File(["png"], "截图.png", { type: "image/png" });
  let finishUpload!: () => void;
  vi.mocked(api.uploadChatImage).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishUpload = () =>
          resolve({ id: uploadId, page: 0, label: file.name, kind: "upload" });
      }),
  );
  await type("Explain the screenshot");
  await act(async () => expect(paste([])).toBe(false));
  await act(async () => expect(paste([file], true)).toBe(true));

  expect(api.uploadChatImage).toHaveBeenCalledExactlyOnceWith(
    doc.id,
    "conversation",
    file,
    expect.any(AbortSignal),
  );
  expect(host.textContent).toContain("正在上传图片");
  expect(button("发送问题").disabled).toBe(true);
  await act(async () =>
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  expect(requests).toHaveLength(0);
  expect(input().value).toBe("Explain the screenshot");

  await act(async () => finishUpload());
  const renderBlockImage = vi.fn(async () => new Blob());
  await act(async () => readerReady({ ...adapter, renderBlockImage }, []));
  await click("查看附件：截图.png");
  const preview = document.querySelector(".image-preview-dialog img");
  expect(preview?.getAttribute("src")).toBe(`/images/${uploadId}.png`);
  expect(renderBlockImage).not.toHaveBeenCalled();
  await click("发送问题");
  expect(requests[0]).toMatchObject({
    prompt: "Explain the screenshot",
    attachments: [{ id: uploadId, label: "截图.png", kind: "upload" }],
  });
});

it("opens the multiple-file picker and shares the four-image limit with document figures", async () => {
  const picker = host.querySelector<HTMLInputElement>(
    '.chat-compose input[type="file"]',
  );
  expect(picker).not.toBeNull();
  expect(picker!.multiple).toBe(true);
  const choose = vi.spyOn(picker!, "click");
  await click("添加图片");
  expect(choose).toHaveBeenCalledOnce();
  const files = Array.from(
    { length: 4 },
    (_, i) => new File(["jpeg"], `diagram-${i}.jpg`, { type: "image/jpeg" }),
  );
  vi.mocked(api.uploadChatImage).mockImplementation(
    async (_id, _session, file) => ({
      id: `upload-${String(files.indexOf(file)).padStart(32, "0")}`,
      page: 0,
      label: file.name,
      kind: "upload",
    }),
  );
  await click("引用图片到 AI 对话");
  await act(async () => chooseFiles(picker!, files));

  expect(api.uploadChatImage).toHaveBeenCalledTimes(3);
  expect(host.querySelectorAll(".chat-compose .image-attachment")).toHaveLength(
    4,
  );
  expect(button("查看附件：diagram-2.jpg")).not.toBeNull();
  expect(button("查看附件：diagram-3.jpg")).toBeNull();
  expect(host.textContent).toContain("每次最多附加 4 张图片");
});

it("reports an upload failure while preserving the draft and attached document figure", async () => {
  const file = new File(["broken"], "damaged.jpg", { type: "image/jpeg" });
  vi.mocked(api.uploadChatImage).mockRejectedValueOnce(
    new Error("无法读取图片"),
  );
  await type("Keep this draft");
  await click("引用图片到 AI 对话");
  await act(async () => {
    paste([file]);
  });

  expect(
    host.querySelector('.chat-compose [role="alert"]')?.textContent,
  ).toContain("无法读取图片");
  expect(input().value).toBe("Keep this draft");
  expect(host.querySelectorAll(".chat-compose .image-attachment")).toHaveLength(
    1,
  );
  expect(button("发送问题").disabled).toBe(false);
});

it("keeps a late image upload out of another document's draft", async () => {
  const file = new File(["png"], "previous.png", { type: "image/png" });
  let finishUpload!: () => void;
  vi.mocked(api.uploadChatImage).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishUpload = () =>
          resolve({ id: uploadId, page: 0, label: file.name, kind: "upload" });
      }),
  );
  await act(async () => {
    paste([file]);
  });
  const signal = vi.mocked(api.uploadChatImage).mock.calls[0]?.[3];
  expect(signal).toBeDefined();

  await act(async () =>
    root.render(<Harness document={paper({ id: "next-document" })} />),
  );
  await act(async () => finishUpload());
  expect(signal?.aborted).toBe(true);
  expect(host.querySelector(".chat-compose .image-attachment")).toBeNull();
});

it("quotes a text selection, focuses the composer and keeps its draft", async () => {
  await type("Explain the difference");
  await act(async () =>
    readerEvents.selection({
      text: "Selected sentence",
      location: { type: "pdf", page: 2, quote: "Selected sentence" },
      anchor: { x: 120, top: 100, bottom: 120 },
    }),
  );
  await click("引用到 AI 对话");
  expect(requests).toHaveLength(0);
  expect(host.querySelector(".quote-chips")?.textContent).toContain(
    "Selected sentence",
  );
  expect(input().value).toBe("Explain the difference");
  expect(document.activeElement === input()).toBe(true);
  expect(host.querySelector('[aria-label="选中文字操作"]')).toBeNull();
});

it("opens the AI connection settings from a draft and gives it the return focus", async () => {
  await type("Continue here after setup");
  await click("引用此段到 AI 对话");
  await act(async () => useReaderStore.setState({ aiConfig: undefined }));

  const configure = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === "配置 AI 连接",
  );
  expect(configure).toBeDefined();
  await act(async () => configure!.click());

  expect(openSettings).toHaveBeenCalledWith({
    section: "connection",
    returnFocus: input(),
  });
  expect(input().value).toBe("Continue here after setup");
  expect(host.querySelector(".quote-chips")?.textContent).toContain(paragraph.text);
  expect(requests).toHaveLength(0);
});

it("shows the reader's back destination when opened from research", async () => {
  const back = vi.fn();
  await act(async () =>
    root.render(<Harness backLabel="返回主题研究" onBack={back} />),
  );
  await click("返回主题研究");
  expect(back).toHaveBeenCalledOnce();
});

it("locates a draft quote by its displayed page without changing the draft", async () => {
  const focusReference = vi.fn(async () => true);
  await act(async () => readerReady({ ...adapter, focusReference }, []));
  await type("Keep this draft");
  await click("引用此段到 AI 对话");
  await click("定位引用 · 第 2 页");

  expect(focusReference).toHaveBeenCalledWith(
    { type: "pdf", page: 2, quote: paragraph.text, rects: [paragraph.bounds] },
    paragraph.text,
  );
  expect(input().value).toBe("Keep this draft");
  expect(requests).toHaveLength(0);
});

it("keeps all six existing quotes and explains the limit when adding another", async () => {
  for (let index = 1; index <= 7; index++) {
    await act(async () =>
      readerEvents.selection({
        text: `Selection ${index}`,
        location: { type: "pdf", page: index },
        anchor: { x: 120, top: 100, bottom: 120 },
      }),
    );
    await click("引用到 AI 对话");
  }

  const quotes = host.querySelector(".quote-chips");
  expect(quotes?.children).toHaveLength(6);
  expect(quotes?.textContent).toContain("Selection 1");
  expect(quotes?.textContent).not.toContain("Selection 7");
  expect(host.textContent).toContain("已添加 6 条引用");
});

it("deduplicates quoted content and lets readers remove it without changing their question", async () => {
  await type("My own question");
  await click("引用此段到 AI 对话");
  await click("引用此段到 AI 对话");
  await click("引用图片到 AI 对话");
  await act(async () =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.startsWith("批注"))!
      .click(),
  );
  await click("引用图片到 AI 对话");
  expect(document.activeElement === input()).toBe(true);
  expect(host.querySelectorAll(".quote-chips > div")).toHaveLength(1);
  expect(host.querySelectorAll(".chat-compose .image-attachment")).toHaveLength(
    1,
  );
  await click("移除引用");
  await click("移除附件：第 3 页 · 图表");
  expect(host.querySelector(".quote-chips")).toBeNull();
  expect(host.querySelector(".chat-compose .image-attachment")).toBeNull();
  expect(input().value).toBe("My own question");
  expect(requests).toHaveLength(0);
});

it("preserves new references and a follow-up draft when an earlier answer finishes", async () => {
  deferAnswer = true;
  await type("First question");
  await click("引用此段到 AI 对话");
  await click("引用图片到 AI 对话");
  await click("发送问题");
  expect(requests).toHaveLength(1);
  expect(host.querySelector(".chat-compose .image-attachment")).toBeNull();
  expect(host.querySelector(".quote-chips")).toBeNull();
  await type("Follow-up question");
  await click("引用图片到 AI 对话");
  await act(async () =>
    readerEvents.blockAction!(
      {
        ...paragraph,
        id: "next-paragraph",
        page: 4,
        text: "New context for the next question.",
      },
      "attach",
    ),
  );
  await act(async () => finishAnswer!());
  expect(requests).toHaveLength(1);
  expect(input().value).toBe("Follow-up question");
  expect(host.querySelector(".quote-chips")?.textContent).toContain(
    "New context for the next question.",
  );
  expect(host.querySelector(".quote-chips")?.textContent).not.toContain(
    "Separate temporal and spatial information.",
  );
  expect(host.querySelectorAll(".chat-compose .image-attachment")).toHaveLength(
    1,
  );
});

it("clears only the submitted references as soon as the answer starts", async () => {
  deferAnswer = true;
  await type("Explain this figure");
  await click("引用此段到 AI 对话");
  await click("引用图片到 AI 对话");
  await click("发送问题");
  expect(session.getSnapshot().busy).toBe(true);
  expect(requests).toHaveLength(1);
  expect(requests[0].attachments).toMatchObject([{ id: "figure" }]);
  expect(requests[0].references).toHaveLength(1);
  expect(input().value).toBe("");
  expect(host.querySelector(".chat-compose .image-attachment")).toBeNull();
  expect(host.querySelector(".quote-chips")).toBeNull();
});

it("keeps the draft and references when preparation rejects the question before sending", async () => {
  await act(async () =>
    readerEvents.selection({
      text: "x".repeat(256001),
      location: { type: "pdf", page: 2 },
      anchor: { x: 120, top: 100, bottom: 120 },
    }),
  );
  await click("引用到 AI 对话");
  await click("引用图片到 AI 对话");
  await type("Keep this question");
  await click("发送问题");
  expect(requests).toHaveLength(0);
  expect(input().value).toBe("Keep this question");
  expect(host.querySelector(".chat-compose .image-attachment")).not.toBeNull();
  expect(host.querySelector(".quote-chips")).not.toBeNull();
});

it("keeps references when another run starts while page context is being prepared", async () => {
  showChatEmpty = true;
  await type("My next question");
  await click("引用图片到 AI 对话");
  let finishContext!: (context: string) => void;
  const context = vi.spyOn(adapter, "getContext").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishContext = resolve;
      }),
  );
  try {
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>("button")]
        .find((item) => item.textContent?.includes("总结当前页面"))!
        .click(),
    );
    deferAnswer = true;
    let running!: Promise<void>;
    await act(async () => {
      running = session.send({
        provider: "api",
        prompt: "Restored running question",
        context: "",
        references: [],
        attachments: [],
      });
    });
    await act(async () => finishContext("Page context"));
    expect(requests).toHaveLength(1);
    expect(requests[0].prompt).toBe("Restored running question");
    expect(input().value).toBe("My next question");
    expect(
      host.querySelector(".chat-compose .image-attachment"),
    ).not.toBeNull();
    await act(async () => {
      finishAnswer!();
      await running;
    });
  } finally {
    context.mockRestore();
  }
});

it("keeps a PDF page-number draft while the visible page changes", async () => {
  const goTo = vi.fn(async () => {});
  await act(async () => {
    readerReady({ ...adapter, goTo }, []);
    readerEvents.location({ type: "pdf", page: 4 }, 0.4);
  });
  const page = host.querySelector<HTMLInputElement>('input[aria-label="跳转 PDF 页码"]')!;
  await act(async () => {
    page.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(page, "9");
    page.dispatchEvent(new Event("input", { bubbles: true }));
    readerEvents.location({ type: "pdf", page: 5 }, 0.5);
  });
  expect(page.value).toBe("9");
  await act(async () => page.form!.requestSubmit());
  expect(goTo).toHaveBeenCalledOnce();
  expect(goTo).toHaveBeenCalledWith({ type: "pdf", page: 9 });
});
