export function expectedHistory(specs: { text: string; observed: boolean; pending: boolean }[]) {
  const users = specs.map(({ text, observed, pending }, i) => {
    const clientId = `local-user-${i}`;
    return {
      id: observed ? `server-${i}` : (pending ? "local-web-" : "local-user-") + i,
      text,
      kind: "dialogue",
      role: "user",
      dialogueKind: "user",
      copyText: text,
      turnId: "turn",
      clientId,
      contextAttachments: [{ label: `Context ${i}`, detail: text }],
      referencedFiles: [{ name: `Note ${i}`, path: `${i}.md` }],
      ...(observed ? {} : { provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: clientId } }),
    };
  });
  const rows = [
    ...users,
    {
      id: "assistant",
      text: "done",
      kind: "dialogue",
      role: "assistant",
      dialogueKind: "assistantResponse",
      dialogueState: "completed",
      turnId: "turn",
    },
  ];
  return ["first", "replayed"].map((checkpoint) => ({ checkpoint, value: rows }));
}
