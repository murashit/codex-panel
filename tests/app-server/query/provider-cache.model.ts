import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type History = "alpha" | "beta" | "replace during subscription" | "replace before reply";

function catalogs(alpha: string[] | null, beta: string[] | null) {
  return { cached: [alpha, beta], published: [alpha, beta] };
}

export const definition = {
  id: "metadata.provider-model-cache",
  law: {
    statement:
      "Concurrent model reads return, publish and cache the catalog for each requested provider regardless of completion order. Replacing the connection stops the old catalog from publishing into the new environment.",
    authority:
      "A [model list request](../src/generated/app-server/v2/ModelListParams.ts) can select a provider. A late reply for provider A cannot supply the choices for provider B.",
    limits:
      "Two providers within one connection, or the same provider across two connections switched during subscription or before its reply.",
  },
  histories: ["alpha", "beta", "replace during subscription", "replace before reply"] as const,
  model: (first: History) =>
    first === "replace during subscription" || first === "replace before reply"
      ? [{ checkpoint: "old reply after replacement", value: { oldNotifications: [], current: ["replacement-model"] } }]
      : [
          { checkpoint: "first reply", value: first === "alpha" ? catalogs(["alpha-model"], null) : catalogs(null, ["beta-model"]) },
          { checkpoint: "both replies", value: catalogs(["alpha-model"], ["beta-model"]) },
          { checkpoint: "caller results", value: [["alpha-model"], ["beta-model"]] },
          { checkpoint: "panels reopened", value: [["alpha-model"], ["beta-model"]] },
        ],
  check: (_, trace, expected) => differs("trace", "metadata.provider-model-cache", trace, expected) ?? pass,
  calibrations: [
    {
      name: "last reply overwrites both providers",
      law: "metadata.provider-model-cache",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((item) => (item.checkpoint === "both replies" ? { ...item, value: catalogs(["beta-model"], ["beta-model"]) } : item)),
    },
  ],
} satisfies OracleDefinition<History>;
