import { oracleProperty } from "@tanstack/oracles";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { reconcileTurnSnapshot } from "../../../../../src/features/chat/domain/thread-stream/turn-snapshot";
import { historyFixture } from "../../application/threads/history-controller.fixture";
import { assistantDialogueFixture } from "../../support/dialogue";
import { sessionStreamItems } from "../../support/thread-stream";
import { userDialogue } from "./turn-snapshot.fixture";
import { definition } from "./turn-snapshot.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/domain/thread-stream/turn-snapshot.ts",
    "src/features/chat/application/state/transitions.ts#reduceTurnCompletedTransition",
    "src/features/chat/application/state/thread-stream.ts#reduceThreadStreamSlice",
  ],
  driver(specs, observe) {
    if (typeof specs === "string") {
      const local = (id: string, text: string, note: string) => ({
        ...userDialogue(id, text, "turn", id),
        referencedFiles: [{ name: note, path: note }],
      });
      const old = userDialogue("old", "Repeat", "turn");
      const unknown = userDialogue("unknown", "Repeat", "turn");
      const explicit = userDialogue("explicit", "Different", "turn", "local-user-explicit");
      const display =
        specs === "old echo after identical send"
          ? [old, local("local-user-new", "Repeat", "New.md")]
          : [
              local("local-user-first", "Repeat", "First.md"),
              local("local-user-second", "Repeat", "Second.md"),
              local("local-user-explicit", "Different", "Identified.md"),
            ];
      if (specs === "partial identical echo") display.pop();
      if (specs === "two anonymous echoes for one send") display.splice(1, 1);
      const saved =
        specs === "old echo after identical send"
          ? [old]
          : specs === "partial identical echo"
            ? [unknown]
            : specs === "two anonymous echoes for one send"
              ? [unknown, userDialogue("other", "Repeat", "turn"), explicit]
              : [unknown, explicit];
      const first = reconcileTurnSnapshot(saved, display);
      const replayed = reconcileTurnSnapshot(saved, first);
      const notes = (items: readonly ThreadStreamItem[]) =>
        items
          .map((item) => [item.id, item.kind === "dialogue" && item.role === "user" ? (item.referencedFiles?.[0]?.path ?? null) : null])
          .sort();
      observe("notes after the first delivery", notes(first));
      if (specs === "partial identical echo") {
        const identifiedNotes = (rows: readonly ThreadStreamItem[]) =>
          rows.flatMap((row) =>
            row.kind === "dialogue" && row.role === "user" ? (row.referencedFiles ?? []).map((file) => file.path) : [],
          );
        observe("known send order after first delivery", identifiedNotes(first));
        observe("known send order after replay", identifiedNotes(replayed));
      }
      observe("notes after replay", notes(replayed));
      if (specs === "old echo after identical send") {
        observe("complete history", notes(reconcileTurnSnapshot([old, userDialogue("new", "Repeat", "turn")], replayed)));
      }
      return;
    }
    if (!Array.isArray(specs) && "steer" in specs) {
      const { sessionActor: session } = historyFixture();
      try {
        const target = { threadId: "thread", revision: session.getSnapshot().context.panelTargetRevision };
        const text = specs.same ? "Repeat" : "Correction";
        const local = (id: string, body: string, note: string) => ({
          ...userDialogue(id, body, "t", id),
          referencedFiles: [{ name: note, path: note }],
        });
        const prompt = local("local-user-first", "Repeat", "A.md"),
          steer = local("local-steer-second", text, "B.md");
        const first = userDialogue("x", "Repeat", "t"),
          second = userDialogue("y", text, "t", specs.steer === "identified" ? steer.clientId : undefined);
        session.send({ type: "turn.optimistic-started", target, item: prompt });
        session.send({ type: "turn.start-acknowledged", target, anchorItemId: prompt.id, turnId: "t" });
        session.send({ type: "thread-stream.user-message-observed", item: first });
        session.send({ type: "thread-stream.pending-steer-added", item: steer });
        if (specs.steer === "removed") session.send({ type: "thread-stream.pending-steer-removed", clientId: steer.id });
        if (specs.steer !== "earlier echo only" && specs.terminalItems !== "steer arrives at completion")
          session.send({ type: "thread-stream.user-message-observed", item: second });
        if (specs.steer === "late refusal") session.send({ type: "thread-stream.pending-steer-removed", clientId: steer.id });
        session.send({
          type: "turn.completed",
          turnId: "t",
          outcome: "completed",
          turnItems:
            specs.terminalItems === "steer arrives at completion" || specs.terminalItems === "steer only"
              ? [second]
              : specs.terminalItems
                ? specs.terminalItems === "prompt only" || specs.steer === "earlier echo only"
                  ? [first]
                  : [first, second]
                : [],
        });
        observe(
          "completed conversation",
          sessionStreamItems(session.getSnapshot()).map((item) => [
            item.id,
            item.kind === "dialogue" && item.role === "user" ? (item.referencedFiles?.[0]?.path ?? null) : null,
          ]),
        );
      } finally {
        session.stop();
      }
      return;
    }
    if (!Array.isArray(specs)) {
      const display = specs.arrivals.map(({ kind, text, turn }, index) =>
        kind === "send"
          ? {
              ...userDialogue(`local-user-${index}`, text, turn ?? ""),
              text: `Composer preview: ${text}`,
              referencedFiles: [{ name: `Note ${index}`, path: `Note ${index}.md` }],
            }
          : { ...userDialogue(`echo-${index}`, text, turn ?? ""), text: `Server preview: ${text}` },
      );
      const snapshot = display.filter((item) => item.id.startsWith("echo-"));
      const rows = reconcileTurnSnapshot(snapshot, display);
      observe(
        "notes in completed turn",
        rows
          .map((item) => [item.id, item.kind === "dialogue" && item.role === "user" ? (item.referencedFiles?.[0]?.path ?? null) : null])
          .sort(),
      );
      return;
    }
    const locals = specs.map(({ text, pending, anonymous }, index) =>
      Object.freeze({
        ...userDialogue(`${pending ? "local-web" : "local-user"}-${index}`, text, "turn", anonymous ? undefined : `local-user-${index}`),
        contextAttachments: [{ label: `Context ${index}`, detail: text }],
        referencedFiles: [{ name: `Note ${index}`, path: `${index}.md` }],
        provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: `local-user-${index}` },
      } satisfies ThreadStreamItem),
    );
    const serverItems = specs.flatMap(({ text, observed, anonymous }, index) =>
      observed ? [Object.freeze(userDialogue(`server-${index}`, text, "turn", anonymous ? undefined : `local-user-${index}`))] : [],
    );
    const assistant = Object.freeze(assistantDialogueFixture("assistant", "done", { turnId: "turn" }) satisfies ThreadStreamItem);
    const turnItems = Object.freeze([...serverItems, assistant]);
    const next = reconcileTurnSnapshot(turnItems, Object.freeze(locals));

    const transcript = (items: readonly ThreadStreamItem[]) =>
      items.map((row) => {
        if (row.kind !== "dialogue") return { kind: row.kind };
        if (row.role !== "user") return { role: row.role, text: row.text };
        const { id, role, text, copyText, contextAttachments, referencedFiles } = row;
        return { id, role, text, copyText, contextAttachments, referencedFiles };
      });
    observe("first", transcript(next));
    observe("replayed", transcript(reconcileTurnSnapshot(turnItems, next)));
    // A live echo can already be visible beside its local send before the server returns the snapshot.
    observe("live echo before completion", transcript(reconcileTurnSnapshot(turnItems, [...locals, ...serverItems])));
    const bySubmission = new Map(serverItems.map((item) => [item.id, item]));
    const interleaved = locals.flatMap((local, index) => {
      const echo = bySubmission.get(`server-${index}`);
      return echo ? [local, echo] : [local];
    });
    observe("echo between sends", transcript(reconcileTurnSnapshot(turnItems, interleaved)));
    const live = [...serverItems, { ...assistant, text: "done with details" }];
    observe("snapshot returns after more text streams", transcript(reconcileTurnSnapshot(turnItems, locals, live)));
  },
});
