import { signal } from "@preact/signals";
import { onTestFinished, vi } from "vitest";
import type { AppServerClient } from "../../src/app-server/connection/client";
import type { CatalogHookMetadata, CatalogModel } from "../../src/app-server/protocol/catalog";
import { AppServerMetadataQueries } from "../../src/app-server/query/metadata-queries";
import { AppServerQueryScope } from "../../src/app-server/query/query-scope";
import { ThreadCatalog } from "../../src/app-server/query/thread-catalog/thread-catalog";
import type { HookItem, ReasoningEffort } from "../../src/domain/runtime/catalog";
import { createThreadMutationAdapter } from "../../src/features/threads/app-server/workflow-adapters";
import type { SettingsResources, SettingsTabHost } from "../../src/settings/contracts";
import { type CodexPanelSettings, DEFAULT_SETTINGS } from "../../src/settings/preferences";
import { threadListRecord } from "../support/thread-catalog";

export function appServerThread(id: string, preview = "Archived thread") {
  return threadListRecord({ id, preview });
}

export function model(modelId: string, efforts: ReasoningEffort[] = ["medium"]): CatalogModel {
  return {
    id: `${modelId}-id`,
    model: modelId,
    displayName: `Display ${modelId}`,
    description: "",
    isDefault: false,
    hidden: false,
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: reasoningEffort })),
    defaultReasoningEffort: "medium",
    inputModalities: ["text"],
    serviceTiers: [],
    defaultServiceTier: null,
  } satisfies CatalogModel;
}

type SettingsHookFixture = Extract<CatalogHookMetadata, { handlerType: "command" }> & HookItem;

export function hook(overrides: Partial<SettingsHookFixture> = {}): SettingsHookFixture {
  return {
    key: "hook-key",
    eventName: "postToolUse",
    handlerType: "command",
    matcher: "apply_patch",
    command: "node hook.js",
    handlerSummary: "node hook.js",
    statusMessage: null,
    sourcePath: "/vault/.codex/hooks.json",
    enabled: true,
    isManaged: false,
    currentHash: "hash",
    trustStatus: "trusted",
    ...overrides,
  };
}

export function settingsClient(
  options: {
    models?: CatalogModel[];
    hooks?: CatalogHookMetadata[];
    hooksError?: Error;
    threads?: ReturnType<typeof appServerThread>[];
  } = {},
) {
  const requestHandlers = {
    "model/list": vi.fn().mockResolvedValue({ data: options.models ?? [model("gpt-5.4")] }),
    "hooks/list": vi.fn().mockImplementation(() => {
      if (options.hooksError) return Promise.reject(options.hooksError);
      return Promise.resolve({
        data: [
          {
            cwd: "/vault",
            hooks: options.hooks ?? [],
            warnings: [],
            errors: [],
          },
        ],
      });
    }),
    "thread/list": vi.fn().mockResolvedValue({ data: options.threads ?? [appServerThread("thread-archived")] }),
    "config/batchWrite": vi.fn().mockResolvedValue({}),
    "thread/unarchive": vi.fn().mockResolvedValue({ thread: appServerThread("thread-archived", "Restored") }),
    "thread/delete": vi.fn().mockResolvedValue({}),
  };
  const request = vi.fn((method: keyof typeof requestHandlers, params?: unknown) => requestHandlers[method](params));
  return { requestHandlers, request };
}

export function archivedActions({ request }: ReturnType<typeof settingsClient>) {
  return request.mock.calls.flatMap(([method, params]) => {
    if (method !== "thread/delete" && method !== "thread/unarchive") return [];
    const { threadId, savedSideChatIds } = params as { threadId: string; savedSideChatIds?: string[] };
    return [[method, threadId, ...(savedSideChatIds ?? [])] as const];
  });
}

export function settingsResources(client = settingsClient()) {
  const clientAccess = { withClient: <T>(use: (client: AppServerClient) => Promise<T>) => use(client as unknown as AppServerClient) };
  const scope = new AppServerQueryScope({ codexPath: "codex", vaultPath: "/vault" }, clientAccess);
  onTestFinished(() => scope.dispose());
  return {
    queries: new AppServerMetadataQueries(scope),
    threadCatalog: new ThreadCatalog(scope),
    threadMutations: createThreadMutationAdapter(clientAccess),
  };
}

export interface SettingsTabHostOptions {
  client?: ReturnType<typeof settingsClient>;
  saveSettings?: (settings: CodexPanelSettings) => Promise<void>;
  replacementResources?: SettingsResources;
  settings?: Partial<CodexPanelSettings>;
}

export function settingsTabHost(options: SettingsTabHostOptions = {}) {
  const preferences = signal({ ...DEFAULT_SETTINGS, ...options.settings });
  return {
    settings: preferences,
    resources: settingsResources(options.client),
    reloadSettings: async () => null,
    publishSettings: async (nextSettings) => {
      await options.saveSettings?.(nextSettings);
      preferences.value = nextSettings;
      return options.replacementResources ?? null;
    },
  } satisfies SettingsTabHost;
}

export async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}
