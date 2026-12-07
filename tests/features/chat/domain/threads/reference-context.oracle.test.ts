import { oracleProperty } from "@tanstack/oracles";
import { referencedThreadContext } from "../../../../../src/features/chat/domain/threads/reference-context";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { definition } from "./reference-context.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/domain/threads/reference-context.ts"],
  driver(turnBytes, observe) {
    const turns = turnBytes.map((bytes, index) => {
      const framing = `Included turn ${String(index + 1)}:\nUser:\n\n\n`;
      const available = bytes - Buffer.byteLength(framing);
      const text = String.fromCharCode(0xe9 + index).repeat(Math.floor(available / 2)) + "a".repeat(available % 2);
      return { messages: [{ kind: "user" as const, text }] };
    });
    const context = referencedThreadContext(panelThreadFixture({ id: "thread" }), { turns, earlierTurnsAvailable: false });
    const dialogue = context.slice(context.indexOf("Included turn "));
    const included = [...dialogue.matchAll(/^Included turn (\d+):$/gm)].map((match) => Number(match[1]));
    observe("dialogue", {
      included,
      complete: turns.flatMap(({ messages }, index) => (messages.some(({ text }) => dialogue.includes(text)) ? [index + 1] : [])),
      truncated: dialogue.includes("[Turn dialogue truncated]"),
      withinBudget: Buffer.byteLength(dialogue) <= 18_000,
    });
  },
});
