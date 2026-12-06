export interface ConfirmationHistory {
  ackFirst: boolean;
  afterMatch: "superseded" | "unchanged" | "reconnect";
}

export function expectedConfirmation({ afterMatch }: ConfirmationHistory) {
  const accepted = afterMatch === "unchanged";
  return {
    accepted,
    active: afterMatch === "superseded" ? "other" : "requested",
    pending: accepted ? { kind: "unchanged" } : { kind: "set", value: "requested" },
  };
}
