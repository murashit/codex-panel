import type { CoverageOptions } from "vitest/node";

export const coverage = {
  provider: "istanbul",
  include: ["src/**/*.{ts,tsx}"],
  exclude: ["src/generated/**"],
  reporter: ["json"],
} satisfies CoverageOptions;
