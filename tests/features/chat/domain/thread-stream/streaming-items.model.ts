export function expectedHistory(chunks: string[]) {
  let text = "";
  return chunks.map((chunk) => {
    text += chunk;
    return {
      checkpoint: "chunk",
      value: [
        ["rendered-assistant", "assistant", "assistantResponse", "turn", `start${text}`],
        ["plan", "plan", "proposedPlan", "turn", text],
        ["turn", text],
      ],
    };
  });
}
