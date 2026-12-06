export function expectedHistory(scenario: string) {
  return scenario === "unchanged" ? null : { objectiveDraft: scenario === "edited" ? "Draft B" : "Draft A" };
}
