import type { OraclePropertyOptions } from "@tanstack/oracles";

export type OracleDefinition<History = unknown, Expected = unknown, Plan = History> = Omit<
  OraclePropertyOptions<History, Expected, Plan>,
  "owns" | "driver"
>;
