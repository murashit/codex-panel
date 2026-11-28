import type { ModelMetadata, SkillMetadata } from "./catalog";
import type { DiagnosticProbeId, DiagnosticProbeResult } from "./diagnostics";
import type { RuntimePermissionProfileSummary } from "./permissions";
import type { RuntimeConfigSnapshot } from "./settings";
import type { RateLimitSnapshot } from "./usage";

export interface ServerInitialization {
  readonly userAgent: string;
  readonly codexHome: string;
  readonly platformFamily: string;
  readonly platformOs: string;
}

export interface MetadataValues {
  readonly runtimeConfig: RuntimeConfigSnapshot;
  readonly models: readonly ModelMetadata[];
  readonly skills: readonly SkillMetadata[];
  readonly permissionProfiles: readonly RuntimePermissionProfileSummary[];
  readonly rateLimits: RateLimitSnapshot | null;
}

export type SharedServerMetadataResourceId = keyof MetadataValues;

interface MetadataValue<Id extends SharedServerMetadataResourceId> {
  readonly id: Id;
  readonly value: MetadataValues[Id] | undefined;
}

type MetadataResources = { readonly runtimeConfig: MetadataValue<"runtimeConfig"> } & {
  readonly [Id in DiagnosticProbeId]: MetadataValue<Id> & { readonly probe: DiagnosticProbeResult };
};

export type SharedServerMetadataResourceFor<Id extends SharedServerMetadataResourceId> = MetadataResources[Id];

export const EMPTY_METADATA_SNAPSHOT_VALUES = {
  runtimeConfig: null,
  models: null,
  skills: null,
  permissionProfiles: null,
  rateLimits: undefined,
} as const satisfies Record<SharedServerMetadataResourceId, null | undefined>;

export type SharedServerMetadataSnapshotValues = {
  readonly [Id in SharedServerMetadataResourceId]: MetadataValues[Id] | (typeof EMPTY_METADATA_SNAPSHOT_VALUES)[Id];
};

export type SkillsMetadataResource = SharedServerMetadataResourceFor<"skills">;
