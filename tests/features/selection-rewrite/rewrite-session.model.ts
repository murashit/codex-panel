export type Result = "success" | "failure";
export function expectedRewrite(results: Result[]) {
  return results.flatMap((result, index) => [
    { checkpoint: "progress", value: ["generating", String(index), null] },
    {
      checkpoint: "settlement",
      value: [result === "success" ? "preview" : "failed", "", result === "success" ? `replacement ${index}` : null],
    },
  ]);
}
