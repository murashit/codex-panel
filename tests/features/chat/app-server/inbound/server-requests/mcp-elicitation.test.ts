import type { ServerRequest } from "../../../../../../src/app-server/connection/rpc-messages";
import { describe, expect, it } from "vitest";
import {
  appServerMcpElicitationResponse as mcpElicitationResponse,
  appServerMcpElicitationRequest as toPendingMcpElicitation,
} from "../../../../../../src/features/chat/app-server/inbound/server-request-adapter";
import type { PendingMcpElicitationField } from "../../../../../../src/features/chat/domain/pending-requests/model";
import type { JsonValue } from "../../../../../../src/generated/app-server/serde_json/JsonValue";
import { expectPresent } from "../../../../../support/expect-present";
import { mcpFormRequestFixture, mcpUrlRequestFixture } from "../../../../../support/server-requests";

const githubForm = { mode: "form", serverName: "github" };
const priorities = [
  { value: "low", label: "Low" },
  { value: "high", label: "High" },
];
const labels = [
  { value: "bug", label: "Bug" },
  { value: "docs", label: "Docs" },
];
const single = (...choices: string[]) => ({ type: "string", enum: choices });
const multiple = (...choices: string[]) => ({ type: "array", items: single(...choices) });

function formFields(input: NonNullable<ReturnType<typeof toPendingMcpElicitation>>) {
  if (input.params.mode !== "form") throw new Error("Expected form mode");
  return input.params.fields;
}

describe("MCP elicitation request model", () => {
  it("maps form schema fields and adapts accepted content", () => {
    const input = expectPresent(toPendingMcpElicitation(formRequest()));

    expect(input).toMatchObject({ requestId: 42, params: { ...githubForm, turnId: null } });
    const fields = [
      { id: "title", type: "string", title: "Title", required: true, value: "Issue", minLength: 1, maxLength: 30 },
      { id: "notify", type: "boolean", value: true },
      { id: "count", type: "integer", value: "2", minimum: 0, maximum: 10 },
      { id: "ratio", type: "number", value: "" },
      { id: "priority", type: "single-select", value: "high", options: priorities },
      { id: "labels", type: "multi-select", value: ["bug"], minItems: 1n, maxItems: 2n, options: labels },
    ] satisfies Partial<PendingMcpElicitationField>[];
    expect(formFields(input)).toEqual(expect.arrayContaining(fields.map((field) => expect.objectContaining(field))));

    const content = { title: "Fix bug", priority: "high", labels: ["bug", "docs"], notify: false, count: 3 };

    expect(mcpElicitationResponse("accept", content)).toEqual({ action: "accept", content, _meta: null });
    expect(mcpElicitationResponse("decline", content)).toEqual({ action: "decline", content: null, _meta: null });
  });

  it.each([
    [
      { ...multiple("a"), minItems: 0, maxItems: 1 },
      { type: "multi-select", minItems: 0n, maxItems: 1n },
    ],
    [
      { ...single("a"), minLength: 1, maxLength: 3 },
      { type: "single-select", minLength: 1, maxLength: 3 },
    ],
  ])("retains finite constraints from opaque OpenAI fields", (schema, expected) => {
    const input = expectPresent(toPendingMcpElicitation(fieldRequest(schema)));
    expect(formFields(input)).toEqual([expect.objectContaining(expected)]);
  });

  it.each([
    { schema: { ...single("a", "b"), default: "unknown" }, required: true, value: null },
    { schema: { ...multiple("a", "b"), default: ["unknown", "b", "b"] }, required: true, value: ["b"] },
    { schema: { ...multiple("a"), minItems: 1, default: ["unknown"] }, required: true, value: [] },
    { schema: { ...single(), default: "unknown" }, required: false, value: null },
    { schema: { ...multiple(), default: ["unknown"] }, required: true, value: [] },
    { schema: { ...multiple(), minItems: 1 }, required: false, value: [] },
    { schema: { ...single(""), default: "" }, required: true, value: "" },
  ])("initializes selections only from offered defaults: %j", ({ schema, required, value }) => {
    const input = expectPresent(toPendingMcpElicitation(fieldRequest(schema, required)));
    expect(formFields(input)).toEqual([expect.objectContaining({ value })]);
  });

  it.each([
    { schema: { type: "string", oneOf: { const: "low", title: "Low" } }, required: false },
    { schema: { type: "string", minLength: -1 }, required: false },
    { schema: { ...multiple("a"), minItems: 1.5 }, required: false },
    { schema: { type: "string", oneOf: [] }, required: false },
    { schema: { type: "string", enum: ["a", 1] }, required: false },
    { schema: { type: "string", oneOf: [{ const: "a" }, {}] }, required: false },
    { schema: { type: "array", items: {} }, required: false },
    { schema: { type: "array", items: { anyOf: [] } }, required: false },
    { schema: single(), required: true },
    { schema: { ...multiple(), minItems: 1 }, required: true },
  ])("does not turn an unusable field into an unconstrained control", ({ schema, required }) => {
    expect(toPendingMcpElicitation(fieldRequest(schema, required))).toBeNull();
  });

  it("maps url mode separately from form content", () => {
    const input = expectPresent(toPendingMcpElicitation(mcpUrlRequestFixture(43, "thread", "turn")));

    expect(input).toMatchObject({
      requestId: 43,
      params: { mode: "url", url: "https://example.com/confirm" },
    });
  });

  it.each(["openai/form", "openaiForm"] as const)("maps OpenAI %s mode through the normal form model", (mode) => {
    const schema = { type: "object", properties: { title: { type: "string", title: "Title" } } };
    const input = expectPresent(toPendingMcpElicitation(openAiForm(schema, mode)));

    expect(input).toMatchObject({ requestId: 45, params: githubForm });
    expect(formFields(input)).toEqual([expect.objectContaining({ id: "title", type: "string" })]);
  });

  it("rejects a form whose required property cannot be presented", () => {
    const request = formRequest();
    if (request.params.mode !== "form") throw new Error("Expected form request");
    request.params.requestedSchema.required = ["missing"];
    expect(toPendingMcpElicitation(request)).toBeNull();
  });
});

function formRequest() {
  const oneOf = priorities.map(({ value, label }) => ({ const: value, title: label }));
  const anyOf = labels.map(({ value, label }) => ({ const: value, title: label }));
  const properties = {
    title: { type: "string", title: "Title", description: "Issue title", default: "Issue", minLength: 1, maxLength: 30 },
    priority: { type: "string", title: "Priority", default: "high", oneOf },
    labels: { type: "array", title: "Labels", minItems: 1n, maxItems: 2n, items: { anyOf }, default: ["bug"] },
    notify: { type: "boolean", title: "Notify", default: true },
    count: { type: "integer", title: "Count", default: 2, minimum: 0, maximum: 10 },
    ratio: { type: "number", title: "Ratio" },
  } satisfies Parameters<typeof mcpFormRequestFixture>[1]["properties"];
  return mcpFormRequestFixture(42, { type: "object", required: ["title"], properties }, { turnId: null });
}

function fieldRequest(schema: JsonValue, required = false) {
  return openAiForm({ type: "object", properties: { value: schema }, required: required ? ["value"] : [] });
}

type McpRequest = Extract<ServerRequest, { method: "mcpServer/elicitation/request" }>;
type OpenAIForm = Extract<McpRequest["params"], { mode: "openai/form" | "openaiForm" }>;

function openAiForm(requestedSchema: OpenAIForm["requestedSchema"], mode: OpenAIForm["mode"] = "openai/form"): McpRequest {
  return {
    id: 45,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "thread",
      turnId: null,
      serverName: "github",
      environmentId: null,
      _meta: null,
      message: "Provide issue details",
      mode,
      requestedSchema,
    },
  };
}
