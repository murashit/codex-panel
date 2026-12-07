import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Provider = "alpha" | "beta";

export const definition = {
  id: "metadata.provider-model-cache",
  law: {
    statement: "Concurrent model reads return and cache the catalog for each requested provider regardless of completion order.",
    authority: "Provider-scoped model requests and snapshots",
    limits: "Two providers with distinct catalogs in one execution scope.",
  },
  histories: ["alpha", "beta"] as const,
  model: (first: Provider) => [
    { checkpoint: "first reply", value: first === "alpha" ? [["alpha-model"], null] : [null, ["beta-model"]] },
    { checkpoint: "both replies", value: [["alpha-model"], ["beta-model"]] },
    { checkpoint: "caller results", value: [["alpha-model"], ["beta-model"]] },
  ],
  check: (_, trace, expected) => differs("trace", "metadata.provider-model-cache", trace, expected) ?? pass,
  calibrations: [
    {
      name: "last reply overwrites both providers",
      law: "metadata.provider-model-cache",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((item) => (item.checkpoint === "both replies" ? { ...item, value: [["beta-model"], ["beta-model"]] } : item)),
    },
  ],
} satisfies OracleDefinition<Provider>;
