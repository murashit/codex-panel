import { defineConfig, type OxlintOverride } from "oxlint";
import hooks from "oxlint-config-presets/react-hooks/recommended.json" with { type: "json" };

function delegatedEvents(files: string[], handler: "onMouseDown" | "onKeyDown" | "onClick"): OxlintOverride {
  const handlers = ["onClick", "onMouseDown", "onMouseUp", "onKeyPress", "onKeyDown", "onKeyUp"];
  return {
    files,
    rules: {
      "jsx-a11y/no-static-element-interactions": ["error", { handlers: handlers.filter((name) => name !== handler) }],
      "jsx-a11y/click-events-have-key-events": handler === "onClick" ? "off" : "error",
    },
  };
}

export default defineConfig({
  rules: {
    // Reordering rows must preserve control identity. Untrusted Markdown goes through Obsidian's renderer.
    "react/no-array-index-key": "error",
    "react/no-danger": "error",
  },
  overrides: [
    {
      files: ["src/**"],
      rules: {
        // Vitest fixtures use callbacks named use, which the Hooks rules treat as hooks.
        ...hooks.rules,
        "react/forbid-dom-props": [
          "error",
          {
            forbid: [
              {
                propName: "title",
                message: "Keyboard users can miss browser tooltips. Use IconButton for icons and show other text inline.",
              },
              ...["defaultValue", "defaultChecked"].map((propName) => ({
                propName,
                disallowedFor: ["input", "select", "textarea"],
                message: "Initial values drift from Preact state. Bind value or checked to the current state.",
              })),
            ],
          },
        ],

        // Preact uses refs for focus and selection and reads the clock when projecting the toolbar.
        "react/refs": "off",
        "react/immutability": "off",
        "react/purity": "off",
        // Obsidian icons use role=img on spans containing an SVG.
        "jsx-a11y/prefer-tag-over-role": "off",
      },
    },
    // The header and navigation row delegate Escape from their child controls.
    delegatedEvents(["src/shared/ui/nav-row.dom.tsx", "src/features/chat/ui/header/header.tsx"], "onKeyDown"),
    // Composer shortcuts use pointer-down to preserve focus in the editor.
    delegatedEvents(["src/features/chat/ui/composer/composer.tsx"], "onMouseDown"),
    // Obsidian-style icon actions and navigation rows handle clicks on a div.
    delegatedEvents(
      [
        "src/shared/ui/icon.dom.tsx",
        "src/features/threads/view/shell.dom.tsx",
        "src/features/chat/ui/{thread-stream/status,toolbar/toolbar}.tsx",
      ],
      "onClick",
    ),
  ],
});
