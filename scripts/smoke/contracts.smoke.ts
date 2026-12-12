import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";
import { signal } from "@preact/signals";
import { expect, it, vi } from "vitest";
import { AppServerClient } from "../../src/app-server/connection/client";
import { codexPanelAppServerInitializeParams } from "../../src/app-server/connection/client-profile";
import { AppServerQueryScope } from "../../src/app-server/query/query-scope";
import { AppServerToolInventoryQueries } from "../../src/app-server/query/tool-inventory-queries";
import { listHookCatalog, listSkillCatalog, setHookItemEnabled, trustHookItem } from "../../src/app-server/services/catalog";
import { runEphemeralStructuredTurn } from "../../src/app-server/services/ephemeral-structured-turn";
import { readEffectiveConfig } from "../../src/app-server/services/runtime-metadata";
import {
  acknowledgeThreadReceipt,
  archiveThread,
  deleteThread,
  listPinnedThreads,
  listThreads,
  readReferencedThreadTranscriptPage,
  readThreadForArchiveExport,
  readThreadReceipt,
  renameThread,
  restoreArchivedThread,
  resumeThread,
  setThreadPinned,
  startThread,
} from "../../src/app-server/services/threads";
import { interruptTurn, startTurn, steerTurn } from "../../src/app-server/services/turns";
import type { ThreadFact } from "../../src/domain/threads/facts";
import { createChatAppServerGateway } from "../../src/features/chat/app-server/session-gateway";
import { executePanelDynamicTool } from "../../src/features/chat/application/dynamic-tools";
import { observeToolInventoryResource, resourceFor } from "../../src/features/chat/host/shell/display-resources";
import { threadFactFromLifecycleNotification } from "../../src/features/threads/app-server/thread-lifecycle-notifications";
import { generateThreadTitleWithCodex } from "../../src/features/threads/app-server/thread-title-generation";

interface ModelRequest {
  model?: string;
  reasoning?: { effort?: string };
  text?: { format?: { schema?: unknown } };
  tools?: { type: string; name?: string; tools?: { type: string; name: string }[] }[];
  input?: { type: string; call_id?: string; output?: unknown }[];
}

const test = it.extend<{
  profile: {
    cwd: string;
    binary: string;
    readLaunchVariables: () => { PANEL_FIXTURE_TOKEN: string };
    holdNextResponse: () => Promise<() => void>;
    modelRequest: () => ModelRequest;
    waitForTurn: (id: string, status?: "completed" | "interrupted") => Promise<void>;
    sendText: (threadId: string, text: string) => Promise<string>;
    client: AppServerClient;
    waitForLifecycleFacts: (...facts: ThreadFact[]) => Promise<void>;
  };
}>({
  profile: async ({ task }, use) => {
    const binary = process.env["PANEL_CODEX_BINARY"];
    if (!binary) throw new Error(`Set PANEL_CODEX_BINARY to run "${task.name}" with the supported native Codex executable.`);
    const cwd = await mkdtemp(join(tmpdir(), "panel-contract-"));
    const home = join(cwd, "profile");
    const fixtureToken = randomUUID();
    const readLaunchVariables = () => ({ CODEX_HOME: home, PANEL_FIXTURE_TOKEN: fixtureToken });
    let responseCount = 0;
    let hold: ((finish: () => void) => void) | undefined;
    let lastModelRequest: ModelRequest = {};
    const lifecycleFacts: ThreadFact[] = [];
    const completedTurns = new Map<string, string>();
    const model = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/responses") {
        res.writeHead(404).end();
        return;
      }
      if (req.headers.authorization !== `Bearer ${fixtureToken}`) {
        res.writeHead(401).end();
        return;
      }
      const body = (await json(req)) as ModelRequest;
      lastModelRequest = body;
      const responseId = `resp_${++responseCount}`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ type: "response.created", response: { id: responseId } })}\n\n`);
      const namespace = body.tools?.find((tool) => tool.type === "namespace" && tool.name === "codex_panel");
      const backlinkTool = namespace?.tools?.find((tool) => tool.type === "function" && tool.name === "list_backlink_notes");
      const result = body.input?.find((i) => i.type === "function_call_output" && i.call_id === "panel_call");
      const answer = body.text?.format?.schema
        ? '{"title":"Planning notes"}'
        : JSON.stringify(result?.output ?? "").includes("Found note.md")
          ? "Found note.md"
          : "Ready.";
      const events = [
        {
          type: "response.output_item.done",
          item:
            backlinkTool && responseCount === 1
              ? {
                  type: "function_call",
                  call_id: "panel_call",
                  namespace: namespace?.name,
                  name: backlinkTool.name,
                  arguments: JSON.stringify({ notePath: "Target.md" }),
                }
              : { type: "message", role: "assistant", id: "msg_1", content: [{ type: "output_text", text: answer }] },
        },
        { type: "response.completed", response: { id: responseId } },
      ];
      const finish = () => res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
      if (hold) {
        hold(finish);
        hold = undefined;
      } else finish();
    });
    const client = new AppServerClient({
      codexPath: binary,
      readLaunchVariables,
      cwd,
      initializeParams: codexPanelAppServerInitializeParams(true),
      handlers: {
        onNotification(event) {
          const fact = threadFactFromLifecycleNotification(event);
          if (fact) lifecycleFacts.push(fact);
          if (event.method === "turn/completed") completedTurns.set(event.params.turn.id, event.params.turn.status);
        },
        onExit() {},
        onLog() {},
        onServerRequest(request, responder) {
          if (request.method !== "item/tool/call") return responder.reject(-32601, "Unexpected server request");
          responder.respond(
            executePanelDynamicTool(request.params, {
              listNotes: (direction, args) =>
                direction === "backlink" && isDeepStrictEqual(args, { notePath: "Target.md" }) ? ["Found note.md"] : [],
              resolveWikilinks: () => [],
            }),
          );
        },
      },
      requestTimeoutMs: 10000,
    });
    try {
      model.listen(0, "127.0.0.1");
      await once(model, "listening");
      const address = model.address();
      if (!address || typeof address === "string") throw new Error("Expected a loopback TCP address");
      const skill = join(home, "skills", "panel-smoke");
      await mkdir(skill, { recursive: true });
      await writeFile(join(skill, "SKILL.md"), "---\nname: panel-smoke\ndescription: Test profile skill\n---\nSample instructions.\n");
      await writeFile(
        join(home, "config.toml"),
        `model = "gpt-5.5"
model_provider = "fixture"
[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:${address.port}/v1"
wire_api = "responses"
requires_openai_auth = false
env_key = "PANEL_FIXTURE_TOKEN"
request_max_retries = 0
stream_max_retries = 0
[[hooks.PreToolUse]]
matcher = "Bash"
[[hooks.PreToolUse.hooks]]
type = "command"
command = "echo panel-smoke"
`,
      );
      await client.connect();
      await use({
        cwd,
        binary,
        readLaunchVariables,
        client,
        waitForLifecycleFacts: (...facts) => expect.poll(() => lifecycleFacts, { timeout: 10000 }).toEqual(expect.arrayContaining(facts)),
        waitForTurn: (id, status = "completed") => expect.poll(() => completedTurns.get(id), { timeout: 10000 }).toBe(status),
        sendText: async (threadId, text) => {
          const { turn } = await startTurn(client, { threadId, clientUserMessageId: randomUUID(), input: [{ type: "text", text }] });
          return turn.id;
        },
        modelRequest: () => lastModelRequest,
        holdNextResponse: () =>
          new Promise((resolve) => {
            hold = resolve;
          }),
      });
    } finally {
      client.disconnect();
      model.closeAllConnections();
      await new Promise<void>((resolve) => model.close(() => resolve()));
      await rm(cwd, { recursive: true, force: true, maxRetries: 5 });
    }
  },
});

test("discovers profile skills and persists trust independently of hook enablement", async ({ profile: { client, cwd } }) => {
  expect((await readEffectiveConfig(client, cwd)).config.model_provider).toBe("fixture");
  expect((await listSkillCatalog(client, cwd)).skills).toContainEqual(
    expect.objectContaining({ name: "panel-smoke", description: "Test profile skill", enabled: true }),
  );
  const readHook = async (command = "echo panel-smoke") => {
    const hook = (await listHookCatalog(client, cwd)).hooks.find((h) => h.handlerSummary === command);
    if (!hook) throw new Error("Expected the profile hook");
    return hook;
  };
  const initial = await readHook();
  expect(initial.enabled).toBe(true);
  expect(initial.trustStatus).not.toBe("trusted");
  await expect(setHookItemEnabled(client, initial, false)).rejects.toThrow("Trust the current hook definition before enabling it.");
  expect((await readHook()).enabled).toBe(true);
  await trustHookItem(client, initial);
  const trusted = await readHook();
  expect(trusted.trustStatus).toBe("trusted");
  await setHookItemEnabled(client, trusted, false);
  const disabled = await readHook();
  expect(disabled).toMatchObject({ enabled: false, trustStatus: "trusted", currentHash: trusted.currentHash });
  await trustHookItem(client, disabled);
  expect((await readHook()).enabled).toBe(false);

  const configPath = join(cwd, "profile", "config.toml");
  const config = await readFile(configPath, "utf8");
  await writeFile(configPath, config.replace("echo panel-smoke", "echo revised"));
  const revised = await readHook("echo revised");
  expect(revised).toMatchObject({ trustStatus: "modified", enabled: false });
  await expect(setHookItemEnabled(client, revised, true)).rejects.toThrow("Trust the current hook definition before enabling it.");
  expect((await readHook("echo revised")).enabled).toBe(false);
});

test("pages chat history and forks the selected conversation prefix before archiving", async ({
  profile: { client, cwd, modelRequest, sendText, waitForLifecycleFacts, waitForTurn },
}) => {
  const recordThreadSubscription = vi.fn();
  const gateway = createChatAppServerGateway({ vaultPath: cwd, currentClient: () => client, recordThreadSubscription });
  const started = await gateway.threadStart.startThread({ ephemeral: false, serviceTier: "priority", permissions: ":workspace" });
  if (started.kind !== "completed") throw Error("Expected the persistent chat to start");
  const id = started.value.thread.id;
  expect(started.value).toMatchObject({
    thread: { ephemeral: false },
    activePermissionProfile: { id: ":workspace" },
    serviceTier: "priority",
  });
  expect(recordThreadSubscription).toHaveBeenCalledExactlyOnceWith(id, client);
  async function completeTurn(text: string) {
    const turnId = await sendText(id, text);
    await waitForTurn(turnId);
    return turnId;
  }
  const first = await completeTurn("Status?");
  const tools = modelRequest().tools?.find((tool) => tool.type === "namespace" && tool.name === "codex_panel")?.tools;
  expect(tools?.find((tool) => tool.name === "resolve_wikilinks")).toMatchObject({
    type: "function",
    parameters: {
      required: ["wikilinks"],
      additionalProperties: false,
      properties: {
        sourcePath: { type: "string" },
        wikilinks: { type: "array", minItems: 1, items: { type: "string" } },
      },
    },
  });
  for (const name of ["list_outgoing_notes", "list_backlink_notes"]) {
    expect(tools?.find((tool) => tool.name === name)).toMatchObject({
      type: "function",
      parameters: { required: ["notePath"], additionalProperties: false },
    });
  }

  const messages = [
    { kind: "user", text: "Status?" },
    { kind: "assistant", text: "Found note.md" },
  ];
  expect((await readReferencedThreadTranscriptPage(client, id)).turns).toEqual([{ messages }]);
  const receipt = await readThreadReceipt(client, id);
  if (!receipt) throw new Error("Expected a read receipt for the completed turn");
  expect((await acknowledgeThreadReceipt(client, id, receipt.revision)).unread).toBe(false);
  const adopt = vi.fn();
  await gateway.threadResume.resumeThread(id, adopt);
  expect(adopt).toHaveBeenCalledWith(
    expect.objectContaining({
      activation: expect.objectContaining({ thread: expect.objectContaining({ id }), modelProvider: "fixture" }),
      rolloutPath: expect.any(String),
      initialHistoryPage: expect.objectContaining({
        turns: [{ id: first, items: expect.arrayContaining([expect.objectContaining({ role: "user", text: "Status?" })]) }],
      }),
    }),
  );
  const second = await completeTurn("Second question");
  expect((await readThreadForArchiveExport(client, id)).transcriptEntries).toMatchObject([
    ...messages,
    { kind: "user", text: "Second question" },
    { kind: "assistant", text: "Found note.md" },
  ]);
  const newest = await gateway.threadHistory.readHistoryPage(id, null, 1);
  expect(newest?.turns.map((t) => t.id)).toEqual([second]);
  if (!newest?.nextCursor) throw Error("Expected a second history page");
  const older = await gateway.threadHistory.readHistoryPage(id, newest.nextCursor, 1);
  expect(older?.turns.map((t) => t.id)).toEqual([first]);
  expect(older?.nextCursor).toBeNull();

  const conversation = (await readReferencedThreadTranscriptPage(client, id)).turns;
  expect(conversation.map((t) => t.messages[0]?.text)).toEqual(["Status?", "Second question"]);
  const latest = await gateway.threadStart.forkThread(id, {});
  const selected = await gateway.threadStart.forkThread(id, { position: { kind: "through-turn", turnId: first } });
  if (latest.kind !== "completed" || selected.kind !== "completed") throw Error("Expected both forks to complete");
  const fork = selected.value.thread;
  expect(new Set([id, latest.value.thread.id, fork.id]).size).toBe(3);
  expect(fork.archived).toBe(false);
  expect((await readReferencedThreadTranscriptPage(client, latest.value.thread.id)).turns).toEqual(conversation);
  expect((await readReferencedThreadTranscriptPage(client, fork.id)).turns).toEqual([{ messages }]);
  await renameThread(client, id, "Panel smoke");
  await setThreadPinned(client, id, true);
  expect(await listPinnedThreads(client, cwd)).toContainEqual(expect.objectContaining({ id, name: "Panel smoke", isPinned: true }));
  await setThreadPinned(client, id, false);
  expect((await listPinnedThreads(client, cwd)).map((t) => t.id)).not.toContain(id);
  await waitForLifecycleFacts(
    { type: "thread-renamed", threadId: id, name: "Panel smoke" },
    { type: "thread-pinned", threadId: id, isPinned: true },
    { type: "thread-pinned", threadId: id, isPinned: false },
  );
  await archiveThread(client, id);
  expect(await listThreads(client, cwd, { archived: true })).toContainEqual(expect.objectContaining({ id, archived: true }));
  expect((await restoreArchivedThread(client, id)).id).toBe(id);
  expect(await listThreads(client, cwd)).toContainEqual(expect.objectContaining({ id, archived: false }));
  expect((await listThreads(client, cwd, { archived: true })).map((t) => t.id)).not.toContain(id);
  await archiveThread(client, fork.id);
  await deleteThread(client, fork.id);
  expect((await listThreads(client, cwd, { archived: true })).map((t) => t.id)).not.toContain(fork.id);

  await waitForLifecycleFacts(
    { type: "thread-archived", threadId: id },
    { type: "thread-unarchived", threadId: id },
    { type: "thread-archived", threadId: fork.id },
    { type: "thread-deleted", threadId: fork.id },
  );
});

test.for(["new turn", "steer"] as const)(
  "retires earlier client context while keeping its history on a plain %s",
  async (flow, { profile }) => {
    const { client, cwd } = profile;
    const { thread } = await startThread(client, { cwd });
    const input = [{ type: "text" as const, text: "Plain follow-up", text_elements: [] }];
    const marker = "Excerpt from the planning note";
    const sendAttachment = () =>
      client.request("turn/start", {
        threadId: thread.id,
        input: [{ type: "text", text: "Use the attachment", text_elements: [] }],
        additionalContext: { note: { kind: "untrusted", value: marker } },
      });
    const attachedMessages = () => (profile.modelRequest().input ?? []).filter((item) => JSON.stringify(item).includes(marker));

    const pending = flow === "steer" ? profile.holdNextResponse() : undefined;
    const first = await sendAttachment();
    if (!pending) await profile.waitForTurn(first.turn.id);
    const finish = await pending;
    expect(attachedMessages()).toHaveLength(1);
    if (finish) {
      const steer = steerTurn(client, thread.id, first.turn.id, input, crypto.randomUUID());
      if (steer.kind === "not-dispatched") throw steer.error;
      await steer.completion;
      finish();
      await profile.waitForTurn(first.turn.id);
    } else {
      const plain = await startTurn(client, { threadId: thread.id, input, clientUserMessageId: crypto.randomUUID() });
      await profile.waitForTurn(plain.turn.id);
    }
    expect(attachedMessages()).toHaveLength(1);
    expect(JSON.stringify(profile.modelRequest().input)).toContain("Plain follow-up");
    // Resubmitting the same stable source distinguishes historical text from a still-active, deduplicated entry.
    const again = await sendAttachment();
    await profile.waitForTurn(again.turn.id);
    expect(attachedMessages()).toHaveLength(2);
  },
);

test("names the first dialogue with the selected model without adding a chat to the catalog", async ({
  profile: { client, cwd, binary, readLaunchVariables, modelRequest },
}) => {
  const dialogue = { userRequest: "Review my project plan", assistantResponse: "The notes are ready." };
  const title = await generateThreadTitleWithCodex(
    (request) => runEphemeralStructuredTurn({ codexPath: binary, cwd, readLaunchVariables }, request),
    dialogue,
    { threadNamingModel: "gpt-5.4", threadNamingEffort: "low" },
  );
  expect(modelRequest()).toMatchObject({ model: "gpt-5.4", reasoning: { effort: "low" } });
  expect(modelRequest().text?.format?.schema).toEqual({
    type: "object",
    properties: { title: { type: "string", minLength: 1, maxLength: 40 } },
    required: ["title"],
    additionalProperties: false,
  });
  const input = JSON.stringify(modelRequest().input);
  expect(input).toContain(dialogue.userRequest);
  expect(input).toContain(dialogue.assistantResponse);
  expect(title).toBe("Planning notes");
  expect(await listThreads(client, cwd)).toEqual([]);
});

test.for(["named", "sandbox"] as const)(
  "inherits %s permissions and separates parent messages in a side chat",
  async (mode, { profile }) => {
    const { client, cwd, sendText, waitForTurn } = profile;
    const { thread } = await startThread(client, { cwd, serviceTier: "priority" });
    await waitForTurn(await sendText(thread.id, "Parent discussion"));
    const gateway = createChatAppServerGateway({ vaultPath: cwd, currentClient: () => client, recordThreadSubscription() {} });
    const fork = await gateway.threadStart.forkSideChat(
      thread.id,
      {
        model: "gpt-5.4",
        reasoningEffort: "high",
        serviceTier: "priority",
        approvalsReviewer: "user",
        ...(mode === "named" ? { permissions: ":workspace" } : { approvalPolicy: "on-request" as const }),
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [cwd],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      },
      () => true,
    );
    if (fork.kind !== "completed") throw Error("Expected side chat to start");
    expect(fork.value).toMatchObject({
      thread: { ephemeral: true },
      model: "gpt-5.4",
      reasoningEffort: "high",
      approvalsReviewer: "user",
      ...(mode === "named"
        ? { activePermissionProfile: { id: ":workspace" } }
        : { sandboxPolicy: { type: "workspaceWrite" }, approvalPolicy: "on-request" }),
    });
    await waitForTurn(await sendText(fork.value.thread.id, "Side question"));
    const request = profile.modelRequest();
    const input = request.input?.map((item) => JSON.stringify(item)) ?? [];
    expect(
      input.filter(
        (item) => item.includes("Parent discussion") || item.includes("Side conversation boundary.") || item.includes("Side question"),
      ),
    ).toEqual([
      expect.stringContaining("Parent discussion"),
      expect.stringContaining("Only messages submitted after this boundary are active user instructions"),
      expect.stringContaining("Side question"),
    ]);
  },
);

test("lists only sessions rooted at the vault and preserves the resumed session directory", async ({
  profile: { client, cwd, modelRequest, sendText, waitForTurn },
}) => {
  const nested = join(cwd, "nested");
  await mkdir(nested);
  const { thread } = await startThread(client, { cwd });
  await waitForTurn(await sendText(thread.id, "Initial question."));
  const { thread: nestedThread } = await startThread(client, { cwd: nested });
  await waitForTurn(await sendText(nestedThread.id, "Question in another directory."));
  expect((await listThreads(client, cwd)).map(({ id }) => id)).toEqual([thread.id]);
  await resumeThread(client, thread.id, cwd);
  await waitForTurn(await sendText(thread.id, "Continue the conversation."));
  const context = modelRequest()
    .input?.filter((item) => JSON.stringify(item).includes("<environment_context>"))
    .at(-1);
  expect(JSON.stringify(context)).toContain(`<cwd>${cwd}</cwd>`);
});

test("history identifies Panel sends without claiming same-text input submitted without a client id", async ({ profile }) => {
  const { client, cwd } = profile;
  const { thread } = await startThread(client, { cwd });
  const input = [{ type: "text" as const, text: "Repeat", text_elements: [] }];
  const pending = profile.holdNextResponse();
  const { turn } = await startTurn(client, { threadId: thread.id, input, clientUserMessageId: "panel-prompt" });
  const finish = await pending;
  try {
    // A legal app-server client, unlike Panel, can submit the same words without claiming a client id.
    await client.request("turn/steer", { threadId: thread.id, expectedTurnId: turn.id, input });
    const local = steerTurn(client, thread.id, turn.id, input, "panel-follow-up");
    if (local.kind === "not-dispatched") throw local.error;
    await local.completion;
  } finally {
    finish();
  }
  await profile.waitForTurn(turn.id);
  const page = await client.request("thread/turns/list", { threadId: thread.id, sortDirection: "asc", itemsView: "full" });
  const users = page.data.flatMap((entry) => entry.items.filter((item) => item.type === "userMessage"));
  expect(users.map((item) => item.clientId)).toEqual(["panel-prompt", null, "panel-follow-up"]);
  expect(new Set(users.map((item) => item.id)).size).toBe(3);
});

test("steers and interrupts an active turn", async ({ profile: { client, cwd, holdNextResponse, sendText, waitForTurn } }) => {
  const pending = holdNextResponse();
  const recordThreadSubscription = vi.fn();
  const gateway = createChatAppServerGateway({ vaultPath: cwd, currentClient: () => client, recordThreadSubscription });
  const started = await gateway.threadStart.startThread({ ephemeral: true, permissions: ":workspace", serviceTier: "priority" });
  if (started.kind !== "completed") throw Error("Expected a temporary chat");
  const { thread } = started.value;
  expect(started.value).toMatchObject({
    thread: { ephemeral: true },
    activePermissionProfile: { id: ":workspace" },
    serviceTier: "priority",
  });
  expect(recordThreadSubscription).toHaveBeenCalledExactlyOnceWith(thread.id, client);
  const turnId = await sendText(thread.id, "Wait for more instructions");
  const finish = await pending;
  await expect(interruptTurn(client, thread.id, randomUUID())).rejects.toThrow();
  const steering = steerTurn(client, thread.id, turnId, [{ type: "text", text: "Stop here" }], crypto.randomUUID());
  if (steering.kind === "not-dispatched") throw steering.error;
  await expect(steering.completion).resolves.toMatchObject({ turnId });
  await interruptTurn(client, thread.id, turnId);
  finish();
  await waitForTurn(turnId, "interrupted");
  expect(await listThreads(client, cwd)).toEqual([]);
});

test("the tool status view follows the active thread when switched or reopened", async ({ profile: { binary, client, cwd } }) => {
  async function threadWithDisabledProvider(name: string) {
    const { thread } = await client.request("thread/start", {
      cwd,
      ephemeral: true,
      config: { mcp_servers: { [name]: { command: process.execPath, enabled: false } } },
    });
    return thread.id;
  }

  const first = await threadWithDisabledProvider("panel_fixture_first");
  const second = await threadWithDisabledProvider("panel_fixture_second");
  const scope = new AppServerQueryScope({ codexPath: binary, vaultPath: cwd }, { withClient: (run) => run(client) });
  const inventory = new AppServerToolInventoryQueries(scope);
  const target = signal<string | undefined>(first);
  const view = resourceFor(target, (id) => observeToolInventoryResource(inventory, id));
  const rows = () =>
    view.value?.mcpServers?.filter((server) => server.name.startsWith("panel_fixture_")).map((s) => [s.name, s.connectionStatus]);
  const stop = view.subscribe(() => {});
  try {
    await expect.poll(rows).toEqual([["panel_fixture_first", "disabled"]]);
    await expect.poll(() => view.value?.plugins).toBeInstanceOf(Array);
    target.value = second;
    expect(rows() ?? []).not.toContainEqual(["panel_fixture_first", "disabled"]);
    await expect.poll(rows).toEqual([["panel_fixture_second", "disabled"]]);
    target.value = undefined;
    expect(view.value).toBeNull();
    target.value = first;
    expect(rows()).toEqual([["panel_fixture_first", "disabled"]]);
  } finally {
    stop();
    scope.dispose();
  }
});
