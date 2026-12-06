export function expectedAnswer({ entries }: { entries: { kind: string; text: string }[]; completionFirst: boolean }) {
  const answer =
    entries
      .filter((e) => e.kind === "agent" && e.text.trim())
      .at(-1)
      ?.text.trim() ?? null;
  return ["streamed", "snapshot"].map((checkpoint) => ({ checkpoint, value: answer }));
}
