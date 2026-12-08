// Both navigation routes must open the actual older conversation and route the next message to it.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

type Route = "search" | "search in available panel" | "load next page" | "retry next page" | "toolbar list";
export const definition = {
  id: "threads.find-and-continue",
  law: {
    statement:
      "A conversation beyond the first page can be found by title or by loading another page. A failed page leaves the current rows available. Opening the result restores its history and sends the next message to that conversation. With an unsent draft in the current panel, the Threads list and Ctrl+Enter use an available panel and preserve the draft. Enter in the picker opens the result in the current panel. Choosing a row from a panel’s own toolbar opens it in that panel.",
    authority: "Maintainer-approved Open thread search and retry from the Threads view.",
    limits: "Two conversations on separate pages and two panels. The retry route has one rejected expansion.",
  },
  histories: ["search", "retry next page", "search in available panel", "load next page", "toolbar list"] as Route[],
  model: (route: Route) => [
    { checkpoint: "first page", value: route.includes("search") ? [] : ["Recent"] },
    ...(route.includes("search")
      ? [{ checkpoint: "search results", value: ["Older research"] }]
      : route === "load next page" || route === "toolbar list"
        ? [{ checkpoint: "loaded page", value: ["Recent", "Older research"] }]
        : [
            { checkpoint: "failed expansion", value: { rows: ["Recent"], opened: "recent", canRetry: true } },
            { checkpoint: "retried page", value: ["Recent", "Older research"] },
          ]),
    ...(route === "retry next page"
      ? []
      : [
          {
            checkpoint: "chosen panel and remaining draft",
            value:
              route === "search" || route === "toolbar list"
                ? {
                    opened: "A",
                    panels: [
                      ["older", ""],
                      [null, ""],
                    ],
                  }
                : {
                    opened: "B",
                    panels: [
                      [null, "Unsent draft A"],
                      ["older", ""],
                    ],
                  },
          },
        ]),
    { checkpoint: "continue", value: { opened: "older", restored: true, sent: [["older", "Continue the research"]] } },
  ],
  check: (_, trace, expected) => differs("conversation", "find and continue", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the older conversation opens but the message goes to the recent one",
      law: "find and continue",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "continue"
            ? { ...entry, value: { opened: "older", restored: true, sent: [["recent", "Continue the research"]] } }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<Route>;
