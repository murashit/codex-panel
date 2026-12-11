import { truncateUtf8, utf8ByteLength } from "../../../../domain/text/text";
import type { Thread } from "../../../../domain/threads/model";
import type { ReferencedThreadTranscriptPage, ReferencedThreadTurn } from "../../../../domain/threads/transcript";

const REFERENCED_THREAD_CONTEXT_MAX_BYTES = 18_000;
const REFERENCED_TURN_MESSAGE_LIMIT = 128;

interface LabeledReferencedThreadMessage {
  label: string;
  text: string;
}

export function referencedThreadContext(thread: Thread, transcript: ReferencedThreadTranscriptPage): string {
  const { turns } = transcript;
  const included: string[] = [];
  let bytes = 0;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn) continue;
    const prefix = `Included turn ${String(index + 1)}:\n`;
    const messages = labeledReferenceMessages(turn);
    const body = messages.map(({ label, text }) => `${label}:\n${text}\n`).join("");
    const value = `${prefix}${body}\n`;
    const nextBytes = utf8ByteLength(value) + (included.length ? 1 : 0);
    if (bytes + nextBytes > REFERENCED_THREAD_CONTEXT_MAX_BYTES) {
      if (included.length === 0) included.unshift(truncatedReferenceTurn(messages, prefix));
      break;
    }
    included.unshift(value);
    bytes += nextBytes;
  }
  const omittedTurns = turns.length - included.length;
  return [
    "Referenced thread context for the current user input:",
    `Thread: ${thread.id}`,
    `Included recent turns: ${String(included.length)}`,
    `Omitted fetched turns due to size: ${String(omittedTurns)}`,
    `Earlier turns not fetched: ${transcript.earlierTurnsAvailable ? "yes" : "no"}`,
    "",
    ...included,
  ].join("\n");
}

function labeledReferenceMessages(turn: ReferencedThreadTurn): LabeledReferencedThreadMessage[] {
  let seenUser = false;
  return turn.messages.map(({ kind, text }) => {
    if (kind !== "user") return { label: kind === "plan" ? "Codex plan" : "Codex", text };
    const label = seenUser ? "User follow-up" : "User";
    seenUser = true;
    return { label, text };
  });
}

function truncatedReferenceTurn(labeled: readonly LabeledReferencedThreadMessage[], prefix: string): string {
  const suffix = "[Turn dialogue truncated]\n\n";
  const bounded =
    labeled.length <= REFERENCED_TURN_MESSAGE_LIMIT
      ? labeled
      : [...labeled.slice(0, 1), ...labeled.slice(1 - REFERENCED_TURN_MESSAGE_LIMIT)];
  const omitted = labeled.length - bounded.length;
  const omissionNotice = omitted > 0 ? `[${String(omitted)} dialogue messages omitted from the middle]\n` : "";
  const fixed = [prefix, omissionNotice, suffix, ...bounded.map((message) => `${message.label}:\n\n`)].join("");
  const textBudget = Math.max(REFERENCED_THREAD_CONTEXT_MAX_BYTES - utf8ByteLength(fixed), 0);
  const perMessageBudget = bounded.length > 0 ? Math.floor(textBudget / bounded.length) : 0;
  const messages = bounded.map((message) => `${message.label}:\n${truncateUtf8(message.text, perMessageBudget)}\n`);
  return `${prefix}${messages[0] ?? ""}${omissionNotice}${messages.slice(1).join("")}${suffix}`;
}
