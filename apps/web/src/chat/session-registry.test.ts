// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { api, RequestError, watchChatRun } from "@interleaf/api";
import * as registry from "./session-registry";
import type { Message } from "@interleaf/core";

vi.mock("@interleaf/api", async (importOriginal) => ({
  RequestError: (await importOriginal<typeof import("@interleaf/api")>())
    .RequestError,
  api: {
    sessionMessages: vi.fn(async () => []),
    chatSessions: vi.fn(async () => []),
    startChatRun: vi.fn(),
  },
  watchChatRun: vi.fn(),
}));
vi.mock("../store", () => ({ refreshAIConfig: vi.fn(async () => {}) }));

afterEach(() => vi.resetAllMocks());

it("forgets only the deleted session and aborts its stale history load", async () => {
  let finish!: (messages: Message[]) => void;
  let signal!: AbortSignal;
  vi.mocked(api.sessionMessages).mockImplementationOnce(
    (_doc, _session, abort) => {
      signal = abort!;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  const deleted = registry.getChatSession("registry-doc", "deleted");
  const retained = registry.getChatSession("registry-doc", "retained");
  const loading = deleted.load();
  expect(signal.aborted).toBe(false);
  registry.forgetChatSession("registry-doc", "deleted");
  expect(signal.aborted).toBe(true);
  finish([
    {
      id: "old-answer",
      documentId: "registry-doc",
      role: "assistant",
      content: "Deleted history",
      createdAt: "",
    },
  ]);
  await loading;
  expect(deleted.getSnapshot().messages).toEqual([]);
  expect(registry.getChatSession("registry-doc", "deleted")).not.toBe(deleted);
  expect(registry.getChatSession("registry-doc", "retained")).toBe(retained);
});

it.each([
  {
    name: "reports HTTP 400 even when an earlier failed run has the same question ID",
    rejection: new RequestError(
      "请配置支持图片的模型",
      undefined,
      undefined,
      400,
    ),
    expectedError: "请配置支持图片的模型",
    latestId: "previous-run",
  },
  {
    name: "recovers an accepted run when the response was lost",
    rejection: new TypeError("Failed to fetch"),
    expectedError: "恢复了已开始的回答",
    latestId: "accepted-run",
  },
])("$name", async ({ rejection, expectedError, latestId }) => {
  const documentId = `registry-${latestId}`;
  const sessionId = "conversation";
  const message: Message = {
    id: "unanswered-question",
    documentId,
    sessionId,
    role: "user",
    content: "Explain this image",
    createdAt: "",
  };
  const previousRun = {
    id: "previous-run",
    documentId,
    sessionId,
    userMessageId: message.id,
    provider: "api",
    status: "failed",
    startedAt: "",
  } as const;
  const conversation = {
    id: sessionId,
    documentId,
    title: "Conversation",
    provider: "api",
    createdAt: "",
    updatedAt: "",
    latestRun: previousRun,
  };
  vi.mocked(api.chatSessions)
    .mockResolvedValueOnce([conversation])
    .mockResolvedValueOnce([conversation])
    .mockResolvedValueOnce([
      { ...conversation, latestRun: { ...previousRun, id: latestId } },
    ]);
  vi.mocked(api.sessionMessages)
    .mockResolvedValueOnce([message])
    .mockResolvedValueOnce([message])
    .mockResolvedValueOnce([message]);
  vi.mocked(api.startChatRun).mockRejectedValueOnce(rejection);
  vi.mocked(watchChatRun).mockImplementation(
    async (_doc, _session, runId, _signal, emit) => {
      emit({
        event: "error",
        data: {
          error: runId === "previous-run" ? "旧的错误" : "恢复了已开始的回答",
        },
      });
    },
  );

  const session = registry.getChatSession(documentId, sessionId);
  await session.load();
  await session.regenerate("api");

  expect(session.getSnapshot().pending?.notice).toContain(expectedError);
});
