import { describe, expect, it } from "vitest";
import type { HistoryTurnRecord, TurnItem } from "../../../../../src/app-server/protocol/turn";
import { agentThreadStreamItem } from "../../../../../src/features/chat/app-server/mappers/thread-stream/agent-items";
import { hookRunThreadStreamItem } from "../../../../../src/features/chat/app-server/mappers/thread-stream/hook-run-items";
import {
  createAutoReviewResultItem,
  createReviewResultItem,
} from "../../../../../src/features/chat/app-server/mappers/thread-stream/review-result-items";
import { taskProgressThreadStreamItem } from "../../../../../src/features/chat/app-server/mappers/thread-stream/task-progress";
import {
  chatThreadHistoryPageFromNewestFirstTurnsPage,
  threadStreamItemFromTurnItem as mapItem,
  threadStreamItemsFromTurn,
} from "../../../../../src/features/chat/app-server/mappers/thread-stream/turn-items";
import type { CommandThreadStreamTarget, ExecutionState } from "../../../../../src/features/chat/domain/thread-stream/items";
import {
  appServerAgentMessageFixture as assistant,
  appServerCompletedTurnFixture as completedTurn,
  appServerUserMessageFixture as user,
} from "../../../../support/app-server-records";
import { auditFacts, permissionProfile } from "../protocol-fixtures";

const assistantDialogue = { kind: "dialogue", role: "assistant" } as const;
const scoutSettings = { model: "gpt-5.5", reasoningEffort: "high" } as const;

describe("turn item conversion preserves app-server semantics", () => {
  it.each(["commentary", "partial_answer", "final_answer", null] as const)("preserves %s assistant text in restored turns", (phase) => {
    const answer = { id: "answer", text: "Answer text" };
    const expected = { ...answer, turnId: "t1", ...assistantDialogue, dialogueState: "completed" };
    expect(restored(assistant(answer.id, answer.text, { phase }))).toMatchObject([expected]);
  });

  it("restores deferred images without treating the reference as an image URL", () => {
    const imageRef = { turnId: "t1", itemId: "u1", index: 0, width: null, height: null, sourceKey: null };
    const turn = {
      ...completedTurn([], { id: "t1" }),
      items: [
        { type: "userMessage", id: "u1", clientId: null, content: [{ type: "image", imageRef, detail: null }] },
        {
          ...imageGeneration,
          id: "image-1",
          revisedPrompt: null,
          imageRef: { ...imageRef, itemId: "image-1" },
          transparentBackground: null,
        },
      ],
    } satisfies HistoryTurnRecord;
    const page = chatThreadHistoryPageFromNewestFirstTurnsPage({ nextCursor: null, data: [turn] });

    expect(page.turns[0]?.items).toMatchObject([
      { id: "u1", kind: "dialogue", text: "[image]", copyText: "[image]" },
      { id: "image-1", kind: "tool", executionState: "completed", imageGeneration: { result: "" } },
    ]);
  });

  it.each(["failed", "interrupted"] as const)("restores a %s turn's error reason from history", (status) => {
    const error = providerError("Try again later.");
    const turn = completedTurn([], { id: "error-turn", ...elapsed, status, error });

    expect(threadStreamItemsFromTurn(turn)).toMatchObject([
      {
        id: "turn-error:error-turn",
        kind: "system",
        text: "The provider stopped responding.",
        noticeSections: [{ body: "Try again later." }],
        provenance: { reason: "turnError" },
      },
    ]);
  });

  it("renders resolved skill references as inline code without changing copy text", () => {
    const copyText = "Use $obsidian-codex-panel-maintain and $missing.";
    expect(mapItem(userWithSkill(copyText))).toMatchObject({ text: "Use `$obsidian-codex-panel-maintain` and $missing.", copyText });
  });

  it("does not rewrite skill references that are already in markdown code", () => {
    const code = [
      "Use `$obsidian-codex-panel-maintain`.",
      "",
      "```text",
      "$obsidian-codex-panel-maintain",
      "```not-a-closing-fence",
      "$obsidian-codex-panel-maintain",
      "```",
      "",
      "    $obsidian-codex-panel-maintain",
    ].join("\n");
    const item = userWithSkill(`${code}\n\nThen $obsidian-codex-panel-maintain.`);
    expect(mapItem(item)).toMatchObject({ text: `${code}\n\nThen \`$obsidian-codex-panel-maintain\`.` });
  });

  it.each([
    ["preserves reasoning text", ["summary"], ["detail"], "summary\n\ndetail"],
    ["keeps empty reasoning text empty so completed placeholders can be hidden", [], [], ""],
  ] satisfies [string, string[], string[], string][])("%s", (_, summary, content, text) => {
    expect(mapItem({ type: "reasoning", id: "r1", summary, content })).toMatchObject({ kind: "reasoning", text });
  });

  it("renders completed proposed plans as copyable assistant markdown", () => {
    const item = mapItem({ type: "plan", id: "p1", text: "<proposed_plan>\n# Plan\n</proposed_plan>" }, "t1");
    const expected = {
      id: "p1",
      ...assistantDialogue,
      text: "# Plan",
      dialogueKind: "proposedPlan",
      dialogueState: "completed",
      turnId: "t1",
    };
    expect(item).toMatchObject(expected);
  });

  it("preserves hook prompt fragments as hook stream text", () => {
    const id = "hook-prompt-1";
    const fragments = [
      { text: "First hook prompt", hookRunId: "hook-run-1" },
      { text: "Second hook prompt", hookRunId: "hook-run-2" },
    ];
    expect(mapItem({ type: "hookPrompt", id, fragments }, "t1")).toMatchObject({
      id,
      kind: "hook",
      role: "tool",
      text: "First hook prompt\n\nSecond hook prompt",
      turnId: "t1",
      sourceItemId: id,
      provenance: { source: "appServer", channel: "turnItem", itemType: "hookPrompt", itemId: id },
    });
  });

  it("formats structured plan progress as task progress", () => {
    const steps = [
      { step: "Inspect code", status: "completed" },
      { step: "Patch UI", status: "inProgress" },
      { step: "Run tests", status: "pending" },
    ] as const;
    const progress = taskProgressThreadStreamItem("t1", "Working plan", structuredClone(steps));
    expect(progress).toMatchObject({ id: "plan-progress-t1", explanation: "Working plan", steps, executionState: "running" });
  });

  it("formats collab agent tool calls as agent activity", () => {
    const item = spawnAgent({
      ...scoutSettings,
      agentsStates: { "child-thread": { status: "completed", message: "Done" } },
    });

    expect(mapItem(item, "t1")).toMatchObject({
      id: "agent-1",
      sourceItemId: "agent-1",
      provenance: { source: "appServer", channel: "turnItem", itemType: "collabAgentToolCall", itemId: "agent-1" },
      kind: "agent",
      role: "tool",
      action: "spawn",
      coordinationUpdate: "snapshot",
      status: "completed",
      senderThreadId: "parent-thread",
      targets: [{ threadId: "child-thread" }],
      prompt: "Inspect the renderer.",
      model: "gpt-5.5",
      reasoningEffort: "high",
      agents: [{ threadId: "child-thread", status: "completed", executionState: "completed", message: "Done" }],
      executionState: "completed",
    });
  });

  it.each([
    ["started", "spawn"],
    ["interacted", "interact"],
    ["interrupted", "interrupt"],
    ["completed", "complete"],
  ] as const)("preserves v2 %s activity and canonical agent identity in restored turns", (kind, action) => {
    const settings = kind === "started" ? scoutSettings : { model: null, reasoningEffort: null };
    const item = subagentActivity(`activity-${kind}`, kind, settings);
    const expected = {
      id: `subagent-activity:activity-${kind}`,
      sourceItemId: `subagent-activity:activity-${kind}`,
      provenance: { source: "appServer", channel: "turnItem", itemType: "subAgentActivity", itemId: `activity-${kind}` },
      kind: "agent",
      role: "tool",
      action,
      coordinationUpdate: kind,
      status: kind,
      senderThreadId: null,
      targets: [{ threadId: "child-thread", label: "/root/scout" }],
      prompt: null,
      model: kind === "started" ? "gpt-5.5" : null,
      reasoningEffort: kind === "started" ? "high" : null,
      agents: [],
      turnId: "t1",
    };

    const items = restored(item);
    expect(items).toMatchObject([expected]);
    expect(items[0]).not.toHaveProperty("executionState");
  });

  it("keeps a v2 activity distinct from its dynamic tool call with the same protocol id", () => {
    const dynamic = dynamicCall({
      id: "spawn-call",
      namespace: "collaboration",
      tool: "spawn_agent",
      arguments: { task_name: "scout" },
      durationMs: 1,
    });
    const activity = subagentActivity("spawn-call", "started");

    expect(restored(dynamic, activity).map((item) => [item.id, item.sourceItemId])).toEqual([
      ["spawn-call", "spawn-call"],
      ["subagent-activity:spawn-call", "subagent-activity:spawn-call"],
    ]);
  });

  it("marks completed spawn calls complete even before child state arrives", () => {
    expect(mapItem(spawnAgent(), "t1")).toMatchObject({ kind: "agent", status: "completed", executionState: "completed" });
  });

  it.each([
    followUp(
      "failed agent over running and completed agents",
      "completed",
      ["failed", "running", "completed"],
      { completed: "completed", running: "running", failed: "errored" },
      "failed",
    ),
    followUp(
      "running agent over completed agents",
      "completed",
      ["running", "completed"],
      { completed: "completed", running: "running" },
      "running",
    ),
    followUp("all completed agents", "inProgress", ["first", "second"], { first: "completed", second: "shutdown" }, "completed"),
    followUp(
      "completed agent with another agent whose state is unknown",
      "completed",
      ["completed", "unknown"],
      { completed: "completed", unknown: "futureStatus" },
      "running",
    ),
    followUp("receiver awaiting its first state", "completed", ["waiting"], {}, "running"),
    followUp("unknown status when neither source supplies a known state", "futureStatus", [], {}, null),
  ])("derives follow-up agent activity from $name", ({ call, executionState }) => {
    expect(agentThreadStreamItem(call, "t1")).toMatchObject({ kind: "agent", executionState });
  });

  it.each([
    ["sendInput", "failed", "failed"],
    ["wait", "inProgress", "running"],
    ["sendInput", "interrupted", "failed"],
  ] as const)("falls back to the %s tool-call status without agent states", (tool, status, executionState) => {
    const call = collabAgentToolCall({ tool, status });
    expect(mapItem(call, "t1")).toMatchObject({ kind: "agent", executionState });
  });

  it("orders agent summaries by thread id independently of protocol object insertion order", () => {
    const agentsStates = {
      "thread-z": { status: "completed", message: "Last" },
      "thread-a": { status: "running", message: "First" },
      "thread-m": undefined,
    } as const;
    const converted = mapItem(collabAgentToolCall({ agentsStates }), "t1");

    expect(converted).toMatchObject({
      kind: "agent",
      agents: [
        { threadId: "thread-a", status: "running", message: "First" },
        { threadId: "thread-m", status: "unknown", message: null },
        { threadId: "thread-z", status: "completed", message: "Last" },
      ],
    });
  });

  const shellTarget = (commandLine: string) => ({ kind: "command", commandLine }) as const;
  it("keeps command output in details instead of inline summaries", () => {
    const output = "stderr with many details";
    const item = shellCommand("npm run check", "npm", { status: "failed", aggregatedOutput: output, exitCode: 1, durationMs: 42 });
    expect(item).toMatchObject({ kind: "command", commandTarget: shellTarget("npm run check"), output, executionState: "failed" });
  });

  it.each([
    [
      "sed -n '1,20p' src/main.ts",
      [{ type: "read", command: "sed", name: "main.ts", path: "/vault/src/main.ts" }],
      { kind: "read", path: "/vault/src/main.ts", name: "main.ts" },
    ],
    ["/bin/zsh -lc 'npm run check'", [{ type: "unknown", command: "zsh" }], shellTarget("npm run check")],
    [
      "cd src && rg target",
      [
        { type: "unknown", command: "cd" },
        { type: "search", command: "rg", query: "target", path: "src" },
      ],
      { kind: "search", query: "target", path: "src" },
    ],
    ["rg --files src/display", [{ type: "listFiles", command: "rg", path: "src/display" }], { kind: "listFiles", path: "src/display" }],
    ["rg --files", [{ type: "listFiles", command: "rg", path: null }], { kind: "listFiles" }],
  ] satisfies [string, Item<"commandExecution">["commandActions"], CommandThreadStreamTarget][])(
    "summarizes %s while retaining the original command for details",
    (command, commandActions, target) => {
      const item = commandExecutionItem({ command, commandActions });
      if (item?.kind !== "command") throw new Error("Expected a command activity");
      expect(item.commandTarget).toEqual(target);
      expect(item.command).toBe(command);
      expect(item.cwd).toBe("/vault");
    },
  );

  it("uses structured command status instead of command or output text", () => {
    const item = shellCommand("echo failed", "echo", { aggregatedOutput: "error appears as search result text", exitCode: 0 });
    expect(item).toMatchObject({ kind: "command", commandTarget: shellTarget("echo failed"), executionState: "completed" });
  });

  const pullRequest = { primaryTarget: { kind: "value", value: "123" }, toolName: "github.pull_request_read" };
  it("omits running qualifiers from command, file change, and tool summaries", () => {
    const running = { status: "inProgress" };
    const command = shellCommand("echo completed", "echo", running);
    expect(command).toMatchObject({ commandTarget: shellTarget("echo completed"), executionState: "running" });
    expect(fileChangeStreamItem(running)).toMatchObject({ changes: [{ path: "src/main.ts" }], executionState: "running" });
    expect(mcpToolCallItem(running)).toMatchObject({ ...pullRequest, executionState: "running" });
  });

  it("summarizes MCP tool calls from structured arguments and errors", () => {
    const call = mcpToolCallItem({
      status: "failed",
      arguments: { owner: "org", repo: "project", id: 123 },
      error: { message: "Not found" },
      durationMs: 10,
    });
    expect(call).toMatchObject({
      kind: "tool",
      ...pullRequest,
      resultLabel: "Not found",
      diagnostics: diagnostics({ "Arguments JSON": '"id": 123', "Error JSON": "Not found" }),
      executionState: "failed",
    });
  });

  it("falls back to the first readable MCP argument when no preferred key is present", () => {
    const call = mcpToolCallItem({ arguments: { ignored: null, owner: [{ name: "org" }], repo: "project" } });
    expect(call).toMatchObject({ primaryTarget: { kind: "value", value: "org" } });
    expect(mcpToolCallItem({ arguments: { ignored: null, empty: [] } })).not.toHaveProperty("primaryTarget");
  });

  it("summarizes dynamic tool calls by their qualified identity", () => {
    const call = dynamicToolCallItem({ contentItems: [{ type: "inputText", text: "ok" }], durationMs: 10 });
    expect(call).toMatchObject({
      kind: "tool",
      primaryTarget: { kind: "value", value: "web.open" },
      toolName: "dynamic tool",
      diagnostics: diagnostics({ "Arguments JSON": "https://example.com", "Result JSON": "inputText" }),
      executionState: "completed",
    });
  });

  it("marks image view summaries as path summaries", () => {
    const path = "/vault/project/assets/image.png";
    const item = mapItem({ type: "imageView", id: "image-1", path }, "t1");
    expect(item).toMatchObject({ kind: "tool", toolName: "imageView", primaryTarget: { kind: "path", path } });
  });

  it("preserves sleep items as completed wait status summaries", () => {
    const item = mapItem({ type: "sleep", id: "sleep-1", durationMs: 2500 }, "t1");
    expect(item).toMatchObject({ kind: "wait", text: "Waited 2.5s", executionState: "completed" });
  });

  const images = [
    { image: { result: "image result" }, expectedResult: "image result", expectedTarget: { kind: "value", value: "image result" } },
    { image: { fileId: "file_123" }, expectedResult: "", expectedTarget: undefined },
  ];

  const imageTool = { kind: "tool", toolName: "imageGeneration" };

  it.each(images)("preserves image generation status, details, and state for $image", ({ image, expectedResult }) => {
    const savedPath = "/vault/project/assets/generated.png";
    expect(mapItem(generatedImage(image, savedPath), "t1")).toMatchObject({
      ...imageTool,
      primaryTarget: { kind: "path", path: savedPath },
      statusLabel: "Completed",
      imageGeneration: { savedPath, revisedPrompt: "A precise UI mockup.", result: expectedResult },
      executionState: "completed",
    });
  });

  it.each(images)("maps image generation without a saved path for $image", ({ image, expectedResult, expectedTarget }) => {
    const mapped = mapItem(generatedImage(image), "t1");
    expect(mapped).toMatchObject({
      ...imageTool,
      imageGeneration: { revisedPrompt: "A precise UI mockup.", result: expectedResult },
    });
    expect(mapped?.kind === "tool" ? mapped.primaryTarget : undefined).toEqual(expectedTarget);
  });

  it("shows distinct nonblank queries in source order in the search summary and details", () => {
    const item = webSearch("search-1", "fallback query", {
      type: "search",
      query: "  codex app-server",
      queries: [" ", "obsidian codex panel ", "codex app-server"],
    });

    const query = "codex app-server; obsidian codex panel; fallback query";
    expect(mapItem(item, "t1")).toMatchObject({
      kind: "tool",
      toolName: "web search",
      operation: "search",
      primaryTarget: { kind: "value", value: query },
      webSearch: { action: "search", query },
    });
  });

  const url = "https://example.com";
  it.each([
    { action: { type: "openPage", url }, details: { action: "open page", url }, target: url },
    { action: { type: "findInPage", url, pattern: "Codex" }, details: { action: "find in page", url, pattern: "Codex" }, target: "Codex" },
    { action: { type: "findInPage", url, pattern: null }, details: { action: "find in page", url }, target: url },
  ] as const)("shows the target and page details for $action", ({ action, details, target }) => {
    expect(mapItem(webSearch("web-action", "", action), "t1")).toMatchObject({
      operation: details.action,
      primaryTarget: { kind: "value", value: target },
      webSearch: details,
    });
  });

  it.each([null, { type: "search", query: null, queries: null }] as const)(
    "shows the item query when the action supplies no search terms (%j)",
    (action) => {
      expect(mapItem(webSearch("search", "fallback", action))).toMatchObject({
        operation: "search",
        primaryTarget: { kind: "value", value: "fallback" },
        webSearch: { query: "fallback" },
      });
    },
  );

  it("keeps a web search recognizable when its target and action are unavailable", () => {
    const item = mapItem(webSearch("search-empty", "", null), "t1");
    expect(item).toMatchObject({ kind: "tool", toolName: "web search", operation: "web search" });
  });

  it("preserves review mode items with their review output", () => {
    for (const [type, id, review, value] of [
      ["enteredReviewMode", "review-entered", "Review started", "Entered review mode"],
      ["exitedReviewMode", "review-exited", "Review finished", "Exited review mode"],
    ] as const) {
      const item = mapItem({ type, id, review }, "t1");
      expect(item).toMatchObject({ kind: "tool", toolName: type, primaryTarget: { kind: "value", value }, output: review });
    }
  });

  it("preserves context compaction items as short status items", () => {
    const id = "compact-1";
    expect(mapItem({ type: "contextCompaction", id }, "t1")).toMatchObject({ kind: "contextCompaction", turnId: "t1", sourceItemId: id });
  });

  it("does not render standalone function-call outputs from durable history", () => {
    const item = { id: "function-output-1", name: "resolve_wikilink", namespace: "codex_panel", output: "resolved" };
    expect(mapItem({ type: "functionCallOutput", ...item }, "t1")).toBeNull();
  });

  it("structures automatic approval review summary messages", () => {
    const message = "Auto-review returned a low-risk allow decision.";
    const summary = `Automatic approval review approved (risk: low, authorization: unknown): ${message}`;
    expect(createReviewResultItem("review-1", summary)).toMatchObject({
      kind: "reviewResult",
      text: `Auto-review approved: ${message}`,
      executionState: "completed",
      review: { auditFacts: auditFacts({ status: "approved", risk: "low", authorization: "unknown", message }) },
    });
  });

  it("structures automatic approval review actions as metadata rows", () => {
    const files = ["/vault/src/display/thread-items.ts", "/vault/tests/display-model.test.ts"];
    const action = { type: "applyPatch", cwd: "/vault", files } as const;
    const completed = createAutoReviewResultItem({ ...approvalReview("approved"), reviewId: "review-1", targetItemId: "patch-1", action });
    const facts = auditFacts({ action: "apply patch", cwd: "/vault", files: "src/display/thread-items.ts\ntests/display-model.test.ts" });
    expect(completed).toMatchObject({
      kind: "reviewResult",
      text: "Auto-review approved: apply patch (2 files)",
      review: { auditFacts: expect.arrayContaining(facts) },
    });
  });

  const cwd = "/vault";
  const host = "api.example.com";
  const target = "api.example.com:443";
  const reason = "Read project notes and contact the API.";
  const connector = { connectorId: "connector-1", connectorName: "Work Calendar", toolTitle: "Create event" };
  it.each([
    [
      "shell command",
      { type: "command", command: "pwd", cwd, source: "shell" },
      "pwd",
      { action: "command", command: "pwd", cwd, "action source": "shell" },
    ],
    [
      "executable without arguments",
      { type: "execve", program: "pwd", argv: [], cwd, source: "unifiedExec" },
      "pwd",
      { action: "execve", program: "pwd", argv: "", cwd, "action source": "unifiedExec" },
    ],
    [
      "terminal input",
      { type: "writeStdin", approvalId: "approval-1", processId: "process-1", stdin: "yes\n", cwd },
      "write stdin to process-1",
      { action: "terminal input", process: "process-1", input: "yes\n", cwd },
    ],
    [
      "network access",
      { type: "networkAccess", target, host, protocol: "https", port: 443 },
      "https://api.example.com:443",
      { action: "network access", target, protocol: "https", host, port: "443" },
    ],
    [
      "MCP tool call with connector metadata",
      { type: "mcpToolCall", server: "calendar", toolName: "create_event", ...connector },
      "calendar.create_event",
      {
        action: "MCP tool call",
        server: "calendar",
        tool: "create_event",
        title: "Create event",
        connector: "Work Calendar",
        "connector id": "connector-1",
      },
    ],
    [
      "MCP tool call without connector metadata",
      { type: "mcpToolCall", server: "filesystem", toolName: "read_file", connectorId: null, connectorName: null, toolTitle: null },
      "filesystem.read_file",
      { action: "MCP tool call", server: "filesystem", tool: "read_file" },
    ],
    [
      "permission request with a reason",
      {
        type: "requestPermissions",
        reason,
        permissions: permissionProfile({ enabled: true }, [
          { path: { type: "path", path: "/vault/notes.md" }, access: "read" },
          { path: { type: "glob_pattern", pattern: "/vault/**/*.md" }, access: "write" },
        ]),
      },
      reason,
      { action: "request permissions", reason, network: "enabled", filesystem: "/vault/notes.md (read)\n/vault/**/*.md (write)" },
    ],
    [
      "permission request without a reason",
      {
        type: "requestPermissions",
        reason: null,
        permissions: permissionProfile({ enabled: false }, [
          { path: { type: "special", value: { kind: "project_roots", subpath: "src" } }, access: "read" },
        ]),
      },
      "permission request",
      { action: "request permissions", network: "disabled", filesystem: "project_roots/src (read)" },
    ],
  ] satisfies [string, AutoReview["action"], string, Record<string, string>][])(
    "preserves %s metadata in completed audit history",
    (_, action, summary, facts) => {
      const completed = createAutoReviewResultItem({
        ...approvalReview("approved"),
        reviewId: "review-1",
        targetItemId: null,
        action,
        review: { status: "approved", riskLevel: null, userAuthorization: null, rationale: null },
      });
      expect(completed).toMatchObject({
        text: `Auto-review approved: ${summary}`,
        executionState: "completed",
      });
      expect(completed.review?.auditFacts).toEqual(auditFacts({ status: "approved", source: "agent", ...facts }));
    },
  );
});

describe("execution state uses typed status adapters before rendered text", () => {
  it("keeps command exit code precedence as a Panel display rule", () => {
    expect(commandExecutionItem({ status: "completed", exitCode: 1 })).toMatchObject({ executionState: "failed", resultLabel: "exit 1" });
    expect(commandExecutionItem({ status: "unknown", exitCode: 0 })).toMatchObject({ executionState: "completed" });
  });

  it("maps app-server status strings into Panel execution states", () => {
    const declined = fileChangeStreamItem({ status: "declined" });
    expect(declined).toMatchObject({ executionState: "failed", statusLabel: "Declined", resultLabel: "declined" });
    expect(mcpToolCallItem({ status: "completed" })).toMatchObject({ executionState: "completed" });
    const progress = taskProgressThreadStreamItem("turn", "Planning", [
      { step: "Read context", status: "pending" },
      { step: "Patch code", status: "completed" },
    ]);
    expect(progress).toMatchObject({ executionState: "running" });
    expect(createAutoReviewResultItem(approvalReview("timedOut"))).toMatchObject({ executionState: "failed" });
    const stopped = hookRunThreadStreamItem(postToolHook(), "turn", "stopped");
    expect(stopped).toMatchObject({ executionState: "failed", statusLabel: "Stopped", resultLabel: "stopped" });
  });

  it("uses dynamic tool success as a display fallback", () => {
    expect(dynamicToolCallItem({ status: "unknown", success: true })).toMatchObject({ executionState: "completed" });
    expect(dynamicToolCallItem({ status: "completed", success: false })).toMatchObject({ executionState: "failed", resultLabel: "failed" });
  });

  it("does not infer unknown status strings with broad matching", () => {
    const unknown = fileChangeStreamItem({ status: "done_with_errors" });
    expect(unknown).toMatchObject({ executionState: null, statusLabel: "Unknown", resultLabel: null });
    expect(commandExecutionItem({ status: "done_with_errors", exitCode: null })).toMatchObject({ executionState: null });
  });
});

function diagnostics(sections: Record<string, string>) {
  return expect.arrayContaining(Object.entries(sections).map(([title, text]) => ({ title, body: expect.stringContaining(text) })));
}

type Item<T extends TurnItem["type"]> = Extract<TurnItem, { type: T }>;
type Overrides<T extends TurnItem["type"]> = Omit<Partial<Item<T>>, "status"> & { status?: string };

function restored(...items: TurnItem[]) {
  return threadStreamItemsFromTurn(completedTurn(items, { id: "t1" }));
}

function webSearch(id: string, query: string, action: Item<"webSearch">["action"]): TurnItem {
  return { type: "webSearch", id, query, action, results: null };
}

const imageGeneration = { type: "imageGeneration", status: "completed", generationId: null, failure: null } as const;

function generatedImage(image: { result: string } | { fileId: string }, savedPath?: string): TurnItem {
  const generated = { ...imageGeneration, id: "image-gen-1", revisedPrompt: "A precise UI mockup.", ...image };
  return savedPath ? { ...generated, savedPath } : generated;
}

function userWithSkill(text: string) {
  const message = user("u1", text);
  message.content.push({ type: "skill", name: "obsidian-codex-panel-maintain", path: "/skills/obsidian-codex-panel-maintain/SKILL.md" });
  return message;
}

const agentDefaults = {
  type: "collabAgentToolCall",
  id: "agent-follow-up",
  tool: "sendInput",
  senderThreadId: "parent-thread",
  model: null,
  reasoningEffort: null,
} as const;

function followUp(
  name: string,
  status: string,
  receiverThreadIds: string[],
  states: Record<string, string>,
  executionState: ExecutionState,
) {
  const agentsStates = Object.fromEntries(Object.entries(states).map(([id, status]) => [id, { status, message: null }]));
  return { name, call: { ...agentDefaults, prompt: null, status, receiverThreadIds, agentsStates }, executionState };
}

function spawnAgent(fields: Partial<Item<"collabAgentToolCall">> = {}) {
  return collabAgentToolCall({
    id: "agent-1",
    tool: "spawnAgent",
    status: "completed",
    receiverThreadIds: ["child-thread"],
    prompt: "Inspect the renderer.",
    ...fields,
  });
}

function collabAgentToolCall(overrides: Partial<Item<"collabAgentToolCall">>): TurnItem {
  return {
    ...agentDefaults,
    status: "inProgress",
    receiverThreadIds: [],
    prompt: "Continue.",
    agentsStates: {},
    ...overrides,
  };
}

type WireActivity =
  | Omit<Item<"commandExecution">, "pluginId" | "scriptPath">
  | Omit<Item<"mcpToolCall">, "environmentId" | "mcpAppUi" | "readOnlyHint">
  | Item<"fileChange" | "dynamicToolCall">;

function activityFixture<T extends WireActivity>(defaults: () => T) {
  return (fields: Overrides<T["type"]>) => mapItem({ ...defaults(), ...fields } as Item<T["type"]>, "turn");
}

const commandExecutionItem = activityFixture(() => commandExecution("command-1", "completed", [{ type: "unknown", command: "npm test" }]));

function shellCommand(command: string, program: string, fields: Overrides<"commandExecution">) {
  return commandExecutionItem({ command, commandActions: [{ type: "unknown", command: program }], ...fields });
}

const fileChangeStreamItem = activityFixture(() => ({
  type: "fileChange",
  id: "patch-1",
  status: "completed",
  changes: [{ path: "src/main.ts", kind: { type: "update", move_path: null }, diff: "@@\n-old\n+new" }],
}));

const mcpToolCallItem = activityFixture(() =>
  mcpCall({ id: "mcp-1", server: "github", tool: "pull_request_read", status: "completed", arguments: { id: 123 } }),
);

const dynamicToolCallItem = activityFixture(dynamicCall);

function dynamicCall(fields: Partial<Item<"dynamicToolCall">> = {}): Item<"dynamicToolCall"> {
  return {
    type: "dynamicToolCall",
    id: "dynamic-1",
    namespace: "web",
    tool: "open",
    arguments: { url: "https://example.com" },
    status: "completed",
    contentItems: null,
    success: true,
    durationMs: null,
    ...fields,
  };
}

type AutoReview = Parameters<typeof createAutoReviewResultItem>[0];

function approvalReview(status: AutoReview["review"]["status"]) {
  return {
    threadId: "thread",
    turnId: "turn",
    startedAtMs: 1,
    completedAtMs: 2,
    reviewId: `review-${status}`,
    targetItemId: "target-1",
    decisionSource: "agent",
    review: { status, riskLevel: "low", userAuthorization: "medium", rationale: "Allowed by policy." },
    action: { type: "applyPatch", cwd: "/vault", files: ["/vault/src/main.ts"] },
  } satisfies AutoReview;
}

const elapsed = { startedAt: 1, completedAt: 2, durationMs: 1 } as const;
type SubagentActivity = Extract<TurnItem, { type: "subAgentActivity" }>;

function subagentActivity(id: string, kind: SubagentActivity["kind"], fields: Partial<SubagentActivity> = {}): SubagentActivity {
  return {
    type: "subAgentActivity",
    id,
    kind,
    model: null,
    reasoningEffort: null,
    agentThreadId: "child-thread",
    agentPath: "/root/scout",
    ...fields,
  };
}

function providerError(additionalDetails: string) {
  return {
    message: "The provider stopped responding.",
    codexErrorInfo: "serverOverloaded",
    additionalDetails,
    misalignment: null,
  } as const;
}

function postToolHook() {
  return {
    id: "hook-1",
    eventName: "postToolUse" as const,
    statusMessage: "Formatted 1 file.",
    startedAt: 1n,
    durationMs: 1n,
    entries: [{ kind: "feedback" as const, text: "ok" }],
  };
}

type McpCall = Extract<TurnItem, { type: "mcpToolCall" }>;

function mcpCall(fields: Pick<McpCall, "id" | "server" | "tool" | "status" | "arguments">) {
  return { type: "mcpToolCall" as const, ...fields, appContext: null, pluginId: null, result: null, error: null, durationMs: null };
}

type Command = Extract<TurnItem, { type: "commandExecution" }>;

function commandExecution(id: string, status: Command["status"], commandActions: Command["commandActions"]) {
  return {
    type: "commandExecution",
    id,
    command: "npm test",
    cwd: "/vault",
    processId: null,
    source: "agent",
    status,
    commandActions,
    aggregatedOutput: null,
    exitCode: null,
    durationMs: null,
  } satisfies Omit<Command, "pluginId" | "scriptPath">;
}
