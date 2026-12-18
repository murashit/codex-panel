import { describe, expect, it } from "vitest";
import type { ServerRequest } from "../../../../../../src/app-server/connection/rpc-messages";
import {
  appServerApprovalResponse as approvalResponse,
  appServerApprovalRequest as toPendingApproval,
} from "../../../../../../src/features/chat/app-server/inbound/server-request-adapter";
import type { PendingApproval } from "../../../../../../src/features/chat/domain/pending-requests/model";
import { expectPresent } from "../../../../../support/expect-present";
import {
  commandApprovalRequestFixture as commandRequest,
  permissionsApprovalRequestFixture as permissionsRequest,
} from "../../../../../support/server-requests";
import { auditFacts, permissionProfile } from "../../protocol-fixtures";

type ApprovalRequest = Parameters<typeof approvalResponse>[0];

const context = { threadId: "thread", turnId: "turn", startedAtMs: 1 };
const acceptOrDecline = ["accept", "decline"] as const;

function pending(request: ServerRequest) {
  return expectPresent(toPendingApproval(request));
}

function approvalResponseAt(request: ApprovalRequest, approval: PendingApproval, index: number) {
  const option = expectPresent(approval.actionOptions?.[index]);
  return approvalResponse(request, option.action);
}

describe("approval model", () => {
  it.each([{ availableDecisions: ["acceptForSession"] }, { availableDecisions: ["accept", "acceptForSession"] }] as const)(
    "rejects persistent decisions for required human approval in both directions ($availableDecisions)",
    ({ availableDecisions }) => {
      const invalid = commandRequest(82, { kind: "humanCommand", availableDecisions: [...availableDecisions] });
      const sessionIndex = availableDecisions.indexOf("acceptForSession");
      expect(toPendingApproval(invalid)).toBeNull();
      const optionId = `approval-option:${sessionIndex}:acceptForSession`;
      expect(() => approvalResponse(invalid, { kind: "approval-option", optionId, intent: "accept-session" })).toThrow("one-time decision");
    },
  );

  it("classifies command approvals and builds v2 decisions", () => {
    const request = commandRequest(1, { command: "npm run build", itemId: "item" });
    const approval = pending(request);

    expect(approval.title).toBe("Command approval");
    expect(approval.summary).toBe("npm run build");
    expect(approval.details).toEqual(auditFacts({ command: "npm run build", cwd: "/tmp/project" }));
    expect(approval.actionOptions?.map((option) => option.label)).toEqual(["Allow", "Allow session", "Deny", "Cancel"]);
    expect(approvalResponseAt(request, approval, 1)).toEqual({ decision: "acceptForSession" });
    expect(() => approvalResponse(request, "accept")).toThrow("Command approval requires an offered option.");
  });

  it("distinguishes terminal input approvals from new command execution", () => {
    const params = {
      ...context,
      kind: "writeStdin" as const,
      itemId: "command",
      approvalId: "approval-1",
      environmentId: null,
      availableDecisions: [...acceptOrDecline],
    };
    const approval = pending({ id: 34, method: "item/commandExecution/requestApproval", params });
    const summary = "Terminal input requested.";
    expect(approval).toMatchObject({ title: "Terminal input approval", summary, resultSummary: summary });
  });

  it("builds permission grants only for accept actions", () => {
    const permissions = { network: { enabled: true }, fileSystem: { read: ["/tmp/reference.md"], write: null } };
    const request = permissionsRequest(2, { itemId: "item", permissions: structuredClone(permissions) });
    expect(approvalResponse(request, "decline")).toEqual({ permissions: {}, scope: "turn" });
    expect(approvalResponse(request, "accept")).toEqual({ permissions, scope: "turn" });
    expect(approvalResponse(request, "accept-session")).toEqual({ permissions, scope: "session" });
  });

  it("normalizes omitted file change optional fields before display", () => {
    const approval = pending({ id: 29, method: "item/fileChange/requestApproval", params: { ...context, itemId: "file" } });
    expect(approval).toMatchObject({ kind: "fileChange", title: "File change approval" });
    expect(approval.summary).toBe("Allow file changes?");
    expect(approval.details).toEqual([]);
  });

  it("uses command approval decisions supplied by app-server", () => {
    const allow = (host: string) => ({ applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "allow" as const } } });
    const allowRegistryDecision = allow("registry.npmjs.org");
    const allowApiDecision = allow("api.github.com");
    const request = commandRequest(30, {
      command: null,
      reason: "Needs network access",
      networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" },
      availableDecisions: [allowRegistryDecision, allowApiDecision, "decline"],
    });
    const approval = pending(request);
    const options = approval.actionOptions ?? [];

    expect(options.map((option) => option.label)).toEqual(["Allow network rule", "Allow network rule", "Deny"]);
    expect(new Set(options.map((option) => option.id)).size).toBe(options.length);
    for (const option of options) {
      expect(option.action).toMatchObject({ kind: "approval-option", optionId: option.id });
    }
    expect(approvalResponseAt(request, approval, 0)).toEqual({ decision: allowRegistryDecision });
    expect(approvalResponseAt(request, approval, 1)).toEqual({ decision: allowApiDecision });
    expect(approvalResponseAt(request, approval, 2)).toEqual({ decision: "decline" });
  });

  it("round-trips command and network rules only when persistent decisions are permitted", () => {
    const command = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm", "test"] } };
    const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "example.com", action: "deny" as const } } };
    const availableDecisions = [command, network];
    const request = commandRequest(32, { availableDecisions: structuredClone(availableDecisions) });
    const human = commandRequest(33, { availableDecisions: structuredClone(availableDecisions), kind: "humanCommand" });
    const options = expectPresent(pending(request).actionOptions);
    const allowCommand = "approval-option:0:acceptWithExecpolicyAmendment";
    const denyHost = "approval-option:1:applyNetworkPolicyAmendment:deny:example.com";
    expect(options).toEqual([
      { id: allowCommand, label: "Allow rule", action: { kind: "approval-option", optionId: allowCommand, intent: "accept-rule" } },
      { id: denyHost, label: "Deny network rule", action: { kind: "approval-option", optionId: denyHost, intent: "decline-rule" } },
    ]);
    const forged = { kind: "approval-option", optionId: denyHost.replace("deny", "allow"), intent: "accept-rule" } as const;
    expect(() => approvalResponse(request, forged)).toThrow("Unknown command approval option");
    expect(toPendingApproval(human)).toBeNull();
    for (const [index, option] of options.entries()) {
      expect(approvalResponse(request, option.action)).toEqual({ decision: availableDecisions[index] });
      expect(() => approvalResponse(human, option.action)).toThrow("one-time decision");
    }
  });

  it.each([
    { name: "missing", decisions: undefined },
    { name: "empty", decisions: [] },
    { name: "unknown", decisions: ["accept", "restartWithNetwork"] },
    { name: "malformed rule", decisions: [{ acceptWithExecpolicyAmendment: { futureRule: ["npm"] } }] },
    {
      name: "ambiguous rule",
      decisions: [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: ["npm"] }, applyNetworkPolicyAmendment: {} }],
    },
    {
      name: "malformed network rule",
      decisions: [{ applyNetworkPolicyAmendment: { network_policy_amendment: { host: "example.com", action: "later" } } }],
    },
  ])("rejects $name command decisions instead of offering a different approval", ({ decisions }) => {
    const request = commandRequest(31, { command: "npm run build" });
    const params = { ...request.params, availableDecisions: decisions };
    expect(toPendingApproval({ ...request, params } as unknown as ApprovalRequest)).toBeNull();
  });

  it("shows approval reasons first in pending request summaries", () => {
    const fields = { command: "npm run build", reason: "Needs unsandboxed access", availableDecisions: [...acceptOrDecline] };
    const command = pending(commandRequest(20, fields));
    const change = pending(fileChange(21, "Write outside workspace"));
    const permissions = pending(permissionsRequest(22));

    expect(command.summary).toBe("Needs unsandboxed access\nnpm run build");
    expect(change.summary).toBe("Write outside workspace\ngrant root: /tmp/project");
    expect(permissions.summary.startsWith("Need network\ncwd: /tmp/project")).toBe(true);
  });

  it("keeps approval details semantic and omits raw payloads", () => {
    const approval = pending(permissionsRequest(23));

    expect(approval.details).toEqual(auditFacts({ reason: "Need network", cwd: "/tmp/project", network: "enabled" }));
  });

  it("preserves whitespace in permission paths shown for approval", () => {
    const permissions = permissionProfile(
      null,
      [
        { path: { type: "path", path: "/tmp/ notes " }, access: "read" },
        { path: { type: "glob_pattern", pattern: "/tmp/ *.md " }, access: "read" },
        { path: { type: "special", value: { kind: "project_roots", subpath: " notes " } }, access: "read" },
        { path: { type: "special", value: { kind: "unknown", path: " custom ", subpath: " cache " } }, access: "write" },
        { path: { type: "special", value: { kind: "project_roots", subpath: " " } }, access: "read" },
        { path: { type: "special", value: { kind: "project_roots", subpath: null } }, access: "read" },
      ],
      { globScanMaxDepth: 4 },
    );
    const approval = pending(permissionsRequest(24, { reason: null, permissions }));

    expect(approval.details).toContainEqual({ key: "glob depth", value: "4" });
    expect(approval.details).toContainEqual({
      key: "filesystem",
      value:
        "/tmp/ notes  (read)\n/tmp/ *.md  (read)\nproject_roots/ notes  (read)\n custom / cache  (write)\nproject_roots/  (read)\nproject_roots (read)",
    });
  });

  it("formats command approval request payloads as compact detail rows", () => {
    const command = "rg TODO src && sed -n '1,20p' src/main.ts";
    const request = commandRequest(25, {
      command,
      reason: "Needs network access",
      networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" },
      commandActions: [
        { type: "search", command: "rg TODO src", query: "TODO", path: "/tmp/project/src" },
        { type: "read", command: "sed -n '1,20p' src/main.ts", name: "main.ts", path: "/tmp/project/src/main.ts" },
        { type: "listFiles", command: "ls", path: null },
      ],
      additionalPermissions: permissionProfile({ enabled: true }, [
        { path: { type: "path", path: "/tmp/project/generated" }, access: "write" },
      ]),
      proposedExecpolicyAmendment: ["rg", "TODO"],
      proposedNetworkPolicyAmendments: [
        { host: "registry.npmjs.org", action: "allow" },
        { host: "example.com", action: "deny" },
      ],
      availableDecisions: [...acceptOrDecline],
    });

    expect(pending(request).details).toEqual(
      auditFacts({
        reason: "Needs network access",
        command,
        cwd: "/tmp/project",
        network: "https://registry.npmjs.org",
        actions: 'search "TODO" in src\nread src/main.ts\nlist files workspace',
        "additional network": "enabled",
        "additional filesystem": "/tmp/project/generated (write)",
        "future command rule": "rg\nTODO",
        "future network rules": "allow registry.npmjs.org\ndeny example.com",
      }),
    );
  });

  it("keeps searches and unclassified commands readable without a query or path", () => {
    const request = commandRequest(27, {
      commandActions: [
        { type: "search", command: "rg", query: null, path: "/tmp/project/src" },
        { type: "search", command: "rg", query: "term", path: null },
        { type: "search", command: "rg", query: null, path: null },
        { type: "unknown", command: "  ls -l  " },
        { type: "unknown", command: " " },
      ],
    });
    const approval = pending(request);
    expect(approval.details).toContainEqual({ key: "actions", value: 'search src\nsearch "term"\nsearch\nls -l\nunknown' });
  });

  it("keeps unknown command approval detail payload entries visible", () => {
    const request = commandRequest(26, { command: null, availableDecisions: [...acceptOrDecline] });
    const params = {
      ...request.params,
      commandActions: [{ path: "/tmp/project/src/main.ts" }, "legacy action"],
      proposedNetworkPolicyAmendments: [{ host: "api.github.com" }, { action: "allow" }, "legacy rule"],
    };
    const approval = pending({ ...request, params } as unknown as ServerRequest);

    expect(approval.details).toEqual(
      auditFacts({
        cwd: "/tmp/project",
        actions: '{\n  "path": "/tmp/project/src/main.ts"\n}\nlegacy action',
        "future network rules": "rule api.github.com\nallow (unknown host)\nlegacy rule",
      }),
    );
  });

  const decisions = ["accept", "acceptForSession", "cancel", "decline"] as const;
  const human = ["accept", "decline", "cancel"] as const;
  it.each([
    ["command approval", commandRequest(3, { availableDecisions: [...decisions] }), decisions],
    ["file change approval", fileChange(4, "write"), decisions],
    ["required human command approval", commandRequest(81, { kind: "humanCommand", availableDecisions: [...human] }), human],
  ] satisfies [string, ApprovalRequest, readonly string[]][])("builds action responses for %s", (_, request, expected) => {
    const approval = pending(request);
    const actions =
      request.method === "item/commandExecution/requestApproval"
        ? (approval.actionOptions ?? []).map((option) => option.action)
        : (["accept", "accept-session", "cancel", "decline"] as const);
    expect(actions.map((action) => approvalResponse(request, action))).toEqual(expected.map((decision) => ({ decision })));
  });
});

function fileChange(id: number, reason: string): Extract<ServerRequest, { method: "item/fileChange/requestApproval" }> {
  return {
    id,
    method: "item/fileChange/requestApproval",
    params: { threadId: "thread", turnId: "turn", itemId: "file", startedAtMs: 1, reason, grantRoot: "/tmp/project" },
  };
}
