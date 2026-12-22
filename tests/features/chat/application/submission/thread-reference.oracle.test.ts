/**
 * A reference attaches the other conversation's recent exchange to the current question. Failed lookups
 * leave the question editable.
 *
 * ```ts
 * submitComposer(host) // → "/refer Research Use that decision" cites the other Research thread
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../../../../../src/app-server/connection/rpc-messages";
import type { CodexInput } from "../../../../../src/domain/input/input";
import { createThreadReferenceResolver } from "../../../../../src/features/chat/app-server/adapters/thread-reference-resolver";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { submitComposer } from "../../../../../src/features/chat/application/submission/composer-submit-command";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../../support/app-server-records";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumeComposerThread } from "../../support/composer-input-fixture";
import { sessionStreamItems } from "../../support/thread-stream";
import { createHost } from "./submission-workflow.fixture";
import { definition } from "./thread-reference.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/domain/threads/links.ts#threadReferenceMarkdown",
    "src/features/chat/application/slash-commands/arguments.ts#resolveThreadCommand",
    "src/features/chat/app-server/adapters/thread-reference-resolver.ts",
    "src/features/chat/domain/threads/reference-context.ts",
    "src/app-server/services/threads.ts#readReferencedThreadTranscriptPage",
    "src/features/chat/application/slash-commands/execute-context.ts#refer",
    "src/features/chat/application/submission/composer-submit-command.ts#executeCommand",
  ],
  async driver(history, observe) {
    const { host, sessionActor, startTurn, dispose } = createHost();
    const lookup = vi.fn(async (method: string, params: ClientRequestParams<"thread/turns/list">) => {
      if (method !== "thread/turns/list") throw new Error("Unknown method");
      if (history === "unavailable") throw new Error("Conversation unavailable");
      if (history === "no saved turns") return { data: [], nextCursor: null };
      if (history === "two complete turns fit" || history === "two complete turns exceed the budget by one byte") {
        const turns = ["First decision", "Final decision"].map((label, index) => {
          const renderedBytes = index === 0 && history === "two complete turns fit" ? 8999 : 9000;
          const overhead = Buffer.byteLength(`Included turn ${index + 1}:\nUser:\n\n\n`);
          const text = label.padEnd(renderedBytes - overhead, ".");
          return appServerCompletedTurnFixture([appServerUserMessageFixture(label, text)], { id: label });
        });
        return { data: turns.reverse(), nextCursor: null };
      }
      if (history === "long recent turn" || history === "many follow-ups" || history === "one message beyond the retained window") {
        const count = history === "many follow-ups" ? 200 : history === "one message beyond the retained window" ? 129 : 2;
        const items = Array.from({ length: count }, (_, index) => {
          const text = `Message ${index} ${"漢字".repeat(history === "long recent turn" ? 4000 : 50)}`;
          return index % 2 === 0 ? appServerUserMessageFixture(String(index), text) : appServerAgentMessageFixture(String(index), text);
        });
        return { data: [appServerCompletedTurnFixture(items)], nextCursor: null };
      }
      return {
        data:
          params.cursor || params.sortDirection === "asc"
            ? [appServerCompletedTurnFixture([appServerAgentMessageFixture("archived", "Obsolete decision")])]
            : [
                appServerCompletedTurnFixture(
                  [
                    appServerAgentMessageFixture("extra", "One more detail"),
                    appServerUserMessageFixture("followup", "Why that choice?"),
                    appServerAgentMessageFixture("reason", "It was reversible"),
                    appServerUserMessageFixture("qualification", "Keep a backup"),
                    { type: "plan", id: "plan", text: "Copy the notebook first" },
                  ],
                  { id: "later" },
                ),
                appServerCompletedTurnFixture(
                  [
                    appServerUserMessageFixture("question", "What did we decide?"),
                    appServerAgentMessageFixture("answer", `Decision from ${params.threadId}`),
                  ],
                  { id: "first" },
                ),
                ...(history === "earlier turns available"
                  ? [
                      appServerCompletedTurnFixture([appServerAgentMessageFixture("earlier", `Previous draft: ${"古い案".repeat(3000)}`)], {
                        id: "earliest",
                      }),
                    ]
                  : []),
              ],
        nextCursor: history === "earlier turns available" ? "older" : null,
      };
    });
    try {
      resumeComposerThread(sessionActor, "A");
      const submission = {
        ...host,
        listedThreads: () => [
          panelThreadFixture({ id: "A", name: history === "complete reference" ? "Research" : "Current" }),
          panelThreadFixture({ id: "B", name: "Research" }),
          panelThreadFixture({ id: "C", name: "Resources" }),
        ],
        referThread: createThreadReferenceResolver({
          currentClient: () => (history === "disconnected" ? null : { request: vi.fn().mockImplementation(lookup) }),
          resolveFileReference: () => null,
        }),
      };
      if (
        history === "correct a missing reference" ||
        history === "correct an ambiguous reference" ||
        history === "correct a reference to the current conversation"
      ) {
        const [name, explanation] =
          history === "correct a missing reference"
            ? ["LostTitle", /no matching thread/i]
            : history === "correct an ambiguous reference"
              ? ["Res", /multiple matching threads/i]
              : ["Current", /current (?:thread|conversation)|itself/i];
        host.composer.setDraft(`/refer ${name} Use that decision`);
        const previousNotices = vi.mocked(host.addSystemMessage).mock.calls.length;
        await submitComposer(submission);
        const notices = vi
          .mocked(host.addSystemMessage)
          .mock.calls.slice(previousNotices)
          .map(([message]) => message);
        observe("unresolved reference", {
          draft: host.composer.draft,
          explained: notices.length > 0 && notices.every((message) => explanation.test(message)),
          reads: lookup.mock.calls.length,
          sends: startTurn.mock.calls.length,
        });
        host.composer.setDraft(host.composer.draft.replace(name, "Research"));
        await submitComposer(submission);
        const sent: CodexInput = startTurn.mock.calls.flatMap(([request]) => request.input);
        const transcript = sessionStreamItems(sessionActor.getSnapshot());
        observe("corrected question", {
          reads: lookup.mock.calls.map(([, params]) => params.threadId),
          destinations: startTurn.mock.calls.map(([request]) => request.threadId),
          question: sent.some((item) => item.type === "text" && item.text.includes("Use that decision")),
          attached: sent.some((item) => item.type === "additionalContext" && item.value.includes("Decision from B")),
          references: transcript.flatMap((item) =>
            item.role === "user" && "text" in item && typeof item.text === "string"
              ? Array.from(item.text.matchAll(/codex:\/\/threads\/([A-Z])/g), (match) => match[1])
              : [],
          ),
          draft: host.composer.draft,
        });
        return;
      }
      host.composer.setDraft("/refer Research Use that decision");
      const completed = await submitComposer(submission).then(
        () => true,
        () => false,
      );
      observe(
        "read from",
        lookup.mock.calls.map(([, params]) => params.threadId),
      );
      observe(
        "sent from current conversation",
        startTurn.mock.calls.map(([request]) => {
          const input: CodexInput = request.input;
          const context = input.find((item) => item.type === "additionalContext" && item.key === "codex_panel_referenced_thread");
          const reference = context?.type === "additionalContext" && context.kind === "untrusted" ? (context.value ?? "") : "";
          const messages = Array.from(
            reference.matchAll(/^(User(?: follow-up)?|Codex(?: plan)?):\s*\n([^\n]+)/gim),
            ([, speaker, message]) => [speaker, message],
          );
          const oversized =
            history === "long recent turn" || history === "many follow-ups" || history === "one message beyond the retained window";
          const count = history === "many follow-ups" ? 200 : history === "one message beyond the retained window" ? 129 : 2;
          const indices = messages.map(([, message]) => Number(message?.match(/^Message (\d+) /)?.[1]));
          const turnNumbers = Array.from(reference.matchAll(/^Included turn (\d+):/gm), ([, number]) => Number(number));
          const reportedTurns = Number(reference.match(/Included recent turns:\s*(\d+)/i)?.[1]);
          const omitted = Number(reference.match(/(\d+) dialogue messages omitted/i)?.[1] ?? 0);
          return {
            destination: request.threadId,
            question: input.some((item) => item.type === "text" && item.text.includes("Use that decision")),
            exchange:
              history === "two complete turns fit" || history === "two complete turns exceed the budget by one byte"
                ? messages.map(([, message]) => message?.replace(/\.+$/u, ""))
                : oversized
                  ? {
                      firstQuestion: messages[0]?.[0] === "User" && indices[0] === 0,
                      latestMessage:
                        messages.at(-1)?.[0] === (count % 2 === 0 ? "Codex" : "User follow-up") && indices.at(-1) === count - 1,
                      ordered: indices.every((index, position) => position === 0 || index > (indices[position - 1] ?? -1)),
                      truncated:
                        Buffer.byteLength(reference.slice(reference.indexOf("Included turn "))) <= 18_000 &&
                        reference.includes("Turn dialogue truncated") &&
                        !reference.includes("漢字".repeat(4000)),
                      omissionsAgree:
                        !reference.includes("[0 dialogue messages omitted") &&
                        omitted === count - indices.length &&
                        (history !== "many follow-ups" || omitted > 0),
                    }
                  : messages,
            mentionsEarlier: reference.includes("Earlier turns not fetched: yes"),
            reportedTurns,
            labeledTurnsInOrder:
              turnNumbers.length === reportedTurns && turnNumbers.every((turn, index) => turn > (turnNumbers[index - 1] ?? 0)),
            omittedForSize: Number(reference.match(/Omitted fetched turns due to size:\s*(\d+)/i)?.[1]),
          };
        }),
      );
      observe(
        "visible question cites Research",
        sessionStreamItems(sessionActor.getSnapshot()).some(
          (item) =>
            item.role === "user" &&
            "text" in item &&
            typeof item.text === "string" &&
            item.text.includes("[Research](codex://threads/B)") &&
            item.text.includes("Use that decision"),
        ),
      );
      observe(
        "lookup failure explained",
        vi.mocked(host.addSystemMessage).mock.calls.some(([message]) => /unavailable|not connected|no readable turns/i.test(message)),
      );
      observe("submission completed", completed);
      observe("open conversation", activeThreadId(sessionActor.getSnapshot()));
    } finally {
      dispose();
    }
  },
});
