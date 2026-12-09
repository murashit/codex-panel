// A side conversation has a separate destination and history. Follow the answer back to the
// parent panel and send another message there while an old child notification can still arrive.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "conversation.side-chat",
  law: {
    statement:
      "A /btw question and its answer stay in their temporary conversation. Closing it leaves the parent available for the next message. Panel requests the parent’s active model, reasoning effort, service tier and permissions for the child in the vault working directory. An unconfirmed parent setting stays with the parent for its next retry. A side question from a parent in Plan mode waits for that mode; when the parent reports no mode, Panel does not invent one. Closing it while the fork is pending releases the child and leaves the parent usable. The temporary conversation stays out of saved history. Before sending the side question, Panel marks inherited history as reference only in the child conversation and adds side-chat instructions without replacing the vault’s developer instructions.",
    authority: "README — side chats and temporary conversations.",
    limits:
      "One parent and one temporary fork, with a child notification before or after the parent's next answer, closure while the server is preparing the fork, a parent model change that Codex could not confirm, or a side question awaiting Plan mode confirmation. The driver observes the boundary delivered to Codex, not how a model follows it.",
  },
  histories: [
    "late child before parent reply",
    "late child after parent reply",
    "close while forking",
    "close while reading config",
    "unconfirmed parent model",
    "side question in plan mode",
  ],
  model: (history: string) => {
    const access = {
      checkpoint: "side conversation access",
      value: {
        cwd: "/vault",
        model: history === "late child after parent reply" ? "writing-model" : "research-model",
        effort: history === "late child after parent reply" ? "low" : "high",
        tier: history === "late child after parent reply" ? "flex" : "fast",
        approval: "on-request",
        reviewer: "auto_review",
        permission: history === "late child after parent reply" ? "read-only" : "research",
        inheritsVaultInstructions: history !== "late child after parent reply",
        hasSideChatBoundary: true,
      },
    };
    if (history === "side question in plan mode")
      return [
        access,
        { checkpoint: "pending child plan confirmation", value: { requested: [["child", "plan"]], sent: false } },
        { checkpoint: "child question after plan confirmation", value: [["child", "Side question"]] },
      ];
    if (history === "unconfirmed parent model")
      return [
        access,
        {
          checkpoint: "unconfirmed model after the child sends",
          value: {
            changes: [
              ["parent", "next-model"],
              ["parent", "next-model"],
            ],
            sideSent: true,
            parentStillWaitingForConfirmation: true,
          },
        },
      ];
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
      {
        checkpoint: "side setup before sending",
        value: { destination: "child", boundary: "marks inherited history as reference", sent: false },
      },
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
          childModeChanges: [],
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
      name: "the child switches to the default model although the parent selected another",
      law: "parent and child",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "side conversation access"
            ? { ...entry, value: { ...(entry.value as object), model: "default-model" } }
            : entry,
        ),
    },
    {
      name: "the child sends the question before Plan mode takes effect",
      law: "parent and child",
      history: { enumerated: 5 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "pending child plan confirmation" ? { ...entry, value: { ...(entry.value as object), sent: true } } : entry,
        ),
    },
    {
      name: "a pending parent-only setting is retried against the child",
      law: "parent and child",
      history: { enumerated: 4 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "unconfirmed model after the child sends"
            ? {
                ...entry,
                value: {
                  ...(entry.value as object),
                  changes: [
                    ["parent", "next-model"],
                    ["child", "next-model"],
                  ],
                },
              }
            : entry,
        ),
    },
    {
      name: "the side question is sent while the boundary is pending",
      law: "parent and child",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "side setup before sending" ? { ...entry, value: { ...(entry.value as object), sent: true } } : entry,
        ),
    },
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
