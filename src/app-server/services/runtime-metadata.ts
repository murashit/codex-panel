import type { ApprovalsReviewer } from "../../domain/runtime/settings";
import type { ClientResponseByMethod } from "../connection/client";
import { accountRateLimitsSummaryFromResponse, rateLimitSnapshotFromAccountRateLimitsResponse } from "../protocol/runtime-metrics";
import type { AppServerRequestClient } from "./request-client";

export function readEffectiveConfig(client: AppServerRequestClient, cwd: string): Promise<ClientResponseByMethod["config/read"]> {
  return client.request("config/read", { cwd, includeLayers: false, excludeOrigins: true });
}

export async function readAccountRateLimits(client: AppServerRequestClient) {
  const response = await client.request("account/rateLimits/read", undefined);
  return { value: rateLimitSnapshotFromAccountRateLimitsResponse(response), summary: accountRateLimitsSummaryFromResponse(response) };
}

export async function readAllowedApprovalsReviewers(
  client: AppServerRequestClient,
): Promise<readonly ApprovalsReviewer[] | null | undefined> {
  try {
    const response = await client.request("configRequirements/read", undefined);
    return response.requirements?.allowedApprovalsReviewers ?? null;
  } catch {
    return undefined;
  }
}
