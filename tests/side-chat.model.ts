// A side conversation has a separate destination and history. Follow the answer back to the
// parent panel and send another message there while an old child notification can still arrive.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "conversation.side-chat",
  law: {
    statement:
      "A /btw question and its answer stay in their temporary conversation. Closing it leaves the parent available for the next message. The child uses the parent's permissions and the vault working directory. Closing it while the fork is pending releases the child and leaves the parent usable. The temporary conversation stays out of saved history.",
    authority: "README — side chats and temporary conversations.",
    limits:
      "One parent and one temporary fork, with a child notification before or after the parent's next answer, or closure while the server is preparing the fork.",
  },
  histories: ["late child before parent reply", "late child after parent reply", "close while forking", "close while reading config"],
  model: (history: string) => {
    const access = {
      checkpoint: "side conversation access",
      value: {
        cwd: "/vault",
        configDirectory: "/vault",
        approval: "on-request",
        reviewer: "auto_review",
        permission: history === "late child after parent reply" ? "read-only" : "research",
      },
    };
    if (history === "close while reading config")
      return [
        { checkpoint: "parent sent before fork reply", value: [["parent", "Continue the original"]] },
        {
          checkpoint: "parent after closing pending child",
          value: {
            destinations: [["parent", "Continue the original"]],
            parentAnswer: true,
            savedThreads: ["parent"],
            releasedChild: false,
            releasedParent: false,
            childInitialized: false,
            createdChild: false,
          },
        },
      ];
    if (history === "close while forking")
      return [
        access,
        { checkpoint: "parent sent before fork reply", value: [["parent", "Continue the original"]] },
        {
          checkpoint: "parent after closing pending child",
          value: {
            destinations: [["parent", "Continue the original"]],
            parentAnswer: true,
            savedThreads: ["parent"],
            releasedChild: true,
            releasedParent: false,
            childInitialized: false,
            createdChild: true,
          },
        },
      ];
    return [
      access,
      { checkpoint: "side answer", value: { childShowsAnswer: true, parentShowsSideAnswer: false, parentThread: "parent" } },
      {
        checkpoint: "after the first late delivery",
        value: {
          waitingForParent: history === "late child before parent reply",
          parentAnswer: history === "late child after parent reply",
          sideAnswer: false,
        },
      },
      {
        checkpoint: "continue in parent",
        value: {
          destinations: [
            ["child", "Side question"],
            ["parent", "Continue the original"],
          ],
          ephemeralFork: true,
          parentAnswer: true,
          sideTextInParent: false,
          savedThreads: ["parent"],
        },
      },
    ];
  },
  check: (_, trace, expected) => differs("conversation", "parent and child", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a child reply appears in the parent",
      law: "parent and child",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "side answer" ? { ...entry, value: { ...(entry.value as object), parentShowsSideAnswer: true } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<string>;
