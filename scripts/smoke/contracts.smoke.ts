import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { AppServerClient } from "../../src/app-server/connection/client";
import { codexPanelAppServerInitializeParams } from "../../src/app-server/connection/client-profile";
import { listHookCatalog, listSkillCatalog, setHookItemEnabled, trustHookItem } from "../../src/app-server/services/catalog";
import { runEphemeralStructuredTurn, structuredStringOutput } from "../../src/app-server/services/ephemeral-structured-turn";
import { readEffectiveConfig } from "../../src/app-server/services/runtime-metadata";
import {
  acknowledgeThreadReceipt,
  archiveThread,
  deleteThread,
  listPinnedThreads,
  listThreads,
  listThreadTurns,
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
import { panelDynamicTools } from "../../src/features/chat/app-server/adapters/dynamic-tool-registration";
import { createChatAppServerGateway } from "../../src/features/chat/app-server/session-gateway";
import { executePanelDynamicTool } from "../../src/features/chat/application/dynamic-tools";

const test = it.extend<{
  profile: {
    cwd: string;
    binary: string;
    readLaunchVariables: () => { PANEL_FIXTURE_TOKEN: string };
    holdNextResponse: () => Promise<() => void>;
    modelInput: () => readonly unknown[];
    client: AppServerClient;
  };
}>({
  profile: async ({ task }, use) => {
    const binary = process.env["PANEL_CODEX_BINARY"];
    if (!binary) throw new Error(`Set PANEL_CODEX_BINARY to run "${task.name}" with the supported native Codex executable.`);
    const cwd = await mkdtemp(join(tmpdir(), "panel-contract-"));
    const home = join(cwd, "profile");
    const previous = process.env["CODEX_HOME"];
    const fixtureToken = randomUUID();
    const readLaunchVariables = () => ({ PANEL_FIXTURE_TOKEN: fixtureToken });
    let responseCount = 0;
    let hold: ((finish: () => void) => void) | undefined;
    let modelInput: readonly unknown[] = [];
    const model = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/responses") {
        res.writeHead(404).end();
        return;
      }
      if (req.headers.authorization !== `Bearer ${fixtureToken}`) {
        res.writeHead(401).end();
        return;
      }
      const body = (await json(req)) as {
        text?: { format?: { schema?: unknown } };
        tools?: { type: string; name?: string; tools?: { type: string; name: string }[] }[];
        input?: { type: string; call_id?: string; output?: unknown }[];
      };
      modelInput = body.input ?? [];
      const responseId = `resp_${++responseCount}`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ type: "response.created", response: { id: responseId } })}\n\n`);
      const namespace = body.tools?.find((tool) => tool.type === "namespace" && tool.name === "codex_panel");
      const backlinkTool = namespace?.tools?.find((tool) => tool.type === "function" && tool.name === "list_backlink_notes");
      const result = body.input?.find((i) => i.type === "function_call_output" && i.call_id === "panel_call");
      const answer = isDeepStrictEqual(body.text?.format?.schema, structuredStringOutput("answer").schema)
        ? '{"answer":"ready"}'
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
      initializeParams: codexPanelAppServerInitializeParams(),
      handlers: {
        onNotification() {},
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
      process.env["CODEX_HOME"] = home;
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
        modelInput: () => modelInput,
        holdNextResponse: () =>
          new Promise((resolve) => {
            hold = resolve;
          }),
      });
    } finally {
      client.disconnect();
      if (previous === undefined) delete process.env["CODEX_HOME"];
      else process.env["CODEX_HOME"] = previous;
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

function waitForTurn(client: AppServerClient, threadId: string, turnId: string, status: "completed" | "interrupted" = "completed") {
  return expect
    .poll(async () => (await listThreadTurns(client, threadId)).data.find((turn) => turn.id === turnId)?.status, { timeout: 10000 })
    .toBe(status);
}

test("pages chat history and forks the selected conversation prefix before archiving", async ({ profile: { client, cwd } }) => {
  const { thread } = await startThread(client, { cwd, dynamicTools: panelDynamicTools() });
  const id = thread.id;
  async function completeTurn(text: string) {
    const { turn } = await startTurn(client, {
      cwd,
      threadId: id,
      clientUserMessageId: crypto.randomUUID(),
      input: [{ type: "text", text }],
    });
    await waitForTurn(client, id, turn.id);
    return turn.id;
  }
  const first = await completeTurn("Status?");
  const messages = [
    { kind: "user", text: "Status?" },
    { kind: "assistant", text: "Found note.md" },
  ];
  expect((await readReferencedThreadTranscriptPage(client, id)).turns).toEqual([{ messages }]);
  const receipt = await readThreadReceipt(client, id);
  if (!receipt) throw new Error("Expected a read receipt for the completed turn");
  expect((await acknowledgeThreadReceipt(client, id, receipt.revision)).unread).toBe(false);
  expect((await resumeThread(client, id, cwd)).initialTurnsPage?.data).toContainEqual(
    expect.objectContaining({ id: first, status: "completed" }),
  );
  const second = await completeTurn("Second question");
  expect((await readThreadForArchiveExport(client, id)).transcriptEntries).toMatchObject([
    ...messages,
    { kind: "user", text: "Second question" },
    { kind: "assistant", text: "Found note.md" },
  ]);
  const gateway = createChatAppServerGateway({ vaultPath: cwd, currentClient: () => client, recordThreadSubscription() {} });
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
  await archiveThread(client, id);
  expect(await listThreads(client, cwd, { archived: true })).toContainEqual(expect.objectContaining({ id, archived: true }));
  expect((await restoreArchivedThread(client, id)).id).toBe(id);
  await archiveThread(client, fork.id);
  await deleteThread(client, fork.id);
  expect((await listThreads(client, cwd, { archived: true })).map((t) => t.id)).not.toContain(fork.id);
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
    const attachedMessages = () => profile.modelInput().filter((item) => JSON.stringify(item).includes(marker));

    const pending = flow === "steer" ? profile.holdNextResponse() : undefined;
    const first = await sendAttachment();
    if (!pending) await waitForTurn(client, thread.id, first.turn.id);
    const finish = await pending;
    expect(attachedMessages()).toHaveLength(1);
    if (finish) {
      const steer = steerTurn(client, thread.id, first.turn.id, input, crypto.randomUUID());
      if (steer.kind === "not-dispatched") throw steer.error;
      await steer.completion;
      finish();
      await waitForTurn(client, thread.id, first.turn.id);
    } else {
      const plain = await startTurn(client, { cwd, threadId: thread.id, input, clientUserMessageId: crypto.randomUUID() });
      await waitForTurn(client, thread.id, plain.turn.id);
    }
    expect(attachedMessages()).toHaveLength(1);
    expect(JSON.stringify(profile.modelInput())).toContain("Plain follow-up");
    // Resubmitting the same stable source distinguishes historical text from a still-active, deduplicated entry.
    const again = await sendAttachment();
    await waitForTurn(client, thread.id, again.turn.id);
    expect(attachedMessages()).toHaveLength(2);
  },
);

test("receives a structured answer without adding a chat to the catalog", async ({
  profile: { client, cwd, binary, readLaunchVariables },
}) => {
  const answer = await runEphemeralStructuredTurn(
    { codexPath: binary, cwd, readLaunchVariables },
    {
      serviceName: "panel-smoke",
      developerInstructions: "Return the requested JSON.",
      prompt: "Status?",
      outputSchema: structuredStringOutput("answer").schema,
      runtimeSettings: { model: null, effort: null },
      timeoutMs: 15000,
      serverRequestRejectionMessage: "Unexpected server request",
      exitedMessage: "Server exited",
      timedOutMessage: "Turn timed out",
    },
  );
  expect(answer).toBe('{"answer":"ready"}');
  expect(await listThreads(client, cwd)).toEqual([]);
});

test("steers and interrupts an active turn", async ({ profile: { client, cwd, holdNextResponse } }) => {
  const pending = holdNextResponse();
  const { thread } = await startThread(client, { cwd });
  const { turn } = await startTurn(client, {
    cwd,
    threadId: thread.id,
    clientUserMessageId: crypto.randomUUID(),
    input: [{ type: "text", text: "Wait for more instructions" }],
  });
  const finish = await pending;
  const steering = steerTurn(client, thread.id, turn.id, [{ type: "text", text: "Stop here" }], crypto.randomUUID());
  if (steering.kind === "not-dispatched") throw steering.error;
  await expect(steering.completion).resolves.toMatchObject({ turnId: turn.id });
  await interruptTurn(client, thread.id, turn.id);
  finish();
  await waitForTurn(client, thread.id, turn.id, "interrupted");
});
