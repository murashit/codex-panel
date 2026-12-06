export function expectedHistory(revision: string) {
  return [
    { checkpoint: "read", value: { revision: "newer", unread: true } },
    { checkpoint: "updates", value: 3 },
    { checkpoint: "ack", value: { revision, unread: false } },
  ];
}
