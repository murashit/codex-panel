export function expectedRpc({ order }: { order: readonly string[] }) {
  const first = order[0];
  const outcome =
    first === "reply"
      ? ["fulfilled", { dataBase64: "ZmlsZQ==" }]
      : ["rejected", first === "deadline" ? "Codex app-server request timed out: fs/readFile" : "Codex app-server disconnected."];
  return [outcome, order.indexOf("reply") < order.indexOf("disconnect") ? ["orphan"] : [], 0];
}
