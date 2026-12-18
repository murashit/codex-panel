import type { AdditionalPermissionProfile } from "../../../../src/generated/app-server/v2/AdditionalPermissionProfile";
import type { FileSystemSandboxEntry } from "../../../../src/generated/app-server/v2/FileSystemSandboxEntry";

export function permissionProfile(
  network: AdditionalPermissionProfile["network"],
  entries: FileSystemSandboxEntry[],
  options: { globScanMaxDepth?: number } = {},
): AdditionalPermissionProfile {
  return { network, fileSystem: { read: null, write: null, entries, ...options } };
}

export function auditFacts(fields: Record<string, string>) {
  return Object.entries(fields).map(([key, value]) => ({ key, value }));
}
