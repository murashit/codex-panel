import type { SkillMetadata } from "../../../../domain/runtime/catalog";
import type { MetadataResourceDiagnostics } from "../../../../domain/runtime/diagnostics";
import type { AppServerExecutionContext } from "../../../../domain/runtime/execution-context";
import type { ToolInventorySnapshot } from "../../../../domain/runtime/tool-inventory";
import type { RateLimitSnapshot } from "../../../../domain/runtime/usage";
import { type RuntimeSettingsResources, runtimeSettingsForSession, threadContextForSession } from "../../application/runtime/snapshot";
import { activeThreadId, type ChatSessionSnapshot } from "../../application/state/model";
import type { ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import { appServerDiagnosticSections } from "../../ui/runtime/diagnostics";
import { runtimePermissionSections } from "../../ui/runtime/permissions";
import {
  effortStatusDetails as buildEffortStatusDetails,
  modelStatusDetails as buildModelStatusDetails,
  statusDetails as buildStatusDetails,
} from "../../ui/runtime/status";
import { toolInventoryDiagnosticSections } from "../../ui/runtime/tool-inventory";
import type { ToolbarStatusRow as DiagnosticRow } from "../../ui/toolbar/model";

export interface ChatPanelRuntimeNotices {
  connectionDiagnosticDetails: () => ThreadStreamNoticeSection[];
  permissionDetails: () => ThreadStreamNoticeSection[];
  modelStatusDetails: () => ThreadStreamNoticeSection[];
  effortStatusDetails: () => ThreadStreamNoticeSection[];
  statusDetails: () => ThreadStreamNoticeSection[];
  toolInventoryDetails: () => ThreadStreamNoticeSection[];
}

interface ChatPanelRuntimeNoticesInput {
  state: () => ChatSessionSnapshot;
  connected: () => boolean;
  appServerContext: AppServerExecutionContext;
  sharedResources: RuntimeSettingsResources & {
    rateLimitsSnapshot(): RateLimitSnapshot | null | undefined;
    metadataDiagnosticsSnapshot(): MetadataResourceDiagnostics;
    skillsSnapshot(): readonly SkillMetadata[] | null;
    toolInventorySnapshot(threadId: string | null): ToolInventorySnapshot | null;
  };
}

export function createChatPanelRuntimeNotices(input: ChatPanelRuntimeNoticesInput): ChatPanelRuntimeNotices {
  return {
    connectionDiagnosticDetails: () => {
      const state = input.state();
      const sections = appServerDiagnosticSections({
        connected: input.connected(),
        configuredCommand: input.appServerContext.codexPath,
        initializeResponse: state.context.connection.initializeResponse,
        diagnostics: input.sharedResources.metadataDiagnosticsSnapshot(),
      });
      return noticeSectionsFromDiagnostics(sections);
    },
    permissionDetails: () => {
      const state = input.state();
      return noticeSectionsFromDiagnostics(
        runtimePermissionSections({
          snapshot: runtimeSettingsForSession(state, input.sharedResources),
          vaultPath: input.appServerContext.vaultPath,
        }),
      );
    },
    modelStatusDetails: () => {
      const state = input.state();
      const snapshot = runtimeSettingsForSession(state, input.sharedResources);
      return noticeSectionsFromRows(buildModelStatusDetails(snapshot));
    },
    effortStatusDetails: () => {
      const state = input.state();
      return noticeSectionsFromRows(buildEffortStatusDetails(runtimeSettingsForSession(state, input.sharedResources)));
    },
    statusDetails: () => {
      const state = input.state();
      return noticeSectionsFromRows(
        buildStatusDetails({
          snapshot: {
            ...threadContextForSession(state, input.sharedResources.runtimeConfigSnapshot()),
            rateLimit: input.sharedResources.rateLimitsSnapshot() ?? null,
          },
          nowMs: Date.now(),
        }),
      );
    },
    toolInventoryDetails: () => {
      const metadataDiagnostics = input.sharedResources.metadataDiagnosticsSnapshot();
      return noticeSectionsFromDiagnostics(
        toolInventoryDiagnosticSections(input.sharedResources.toolInventorySnapshot(activeThreadId(input.state())), {
          value: input.sharedResources.skillsSnapshot() ?? [],
          probe: metadataDiagnostics.probes.skills,
        }),
      );
    },
  };
}

function noticeSectionsFromDiagnostics(
  sections: readonly { title: string; rows: readonly { label: string; value: string }[] }[],
): ThreadStreamNoticeSection[] {
  return sections.map((section) => ({
    title: section.title,
    auditFacts: section.rows.map((row) => ({ key: row.label, value: row.value })),
  }));
}

function noticeSectionsFromRows(rows: readonly DiagnosticRow[]): ThreadStreamNoticeSection[] {
  return [{ auditFacts: rows.map((row) => ({ key: row.label, value: row.value })) }];
}
