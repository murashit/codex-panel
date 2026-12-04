# Codex Panel

Codex Panel brings Codex into Obsidian, so you can work with it alongside your notes using your existing Codex setup.

![Codex Panel](assets/screenshot.webp)

## Connect your notes and Codex

- Mention the open note with `@active` or include selected text with `@selection`. Reference daily notes with `@today`, `@tomorrow`, or `@yesterday`.
- Write prompts with wikilink completion for notes and headings. Links and tags in replies work as they do in your notes.
- Attach files and images, or use `/web` to bring web content into a prompt.
- Use **Rewrite selection** to suggest edits based on the surrounding note. Preview the diff before applying the changes.

## Work with Codex in Obsidian

- Follow tool activity and subagent progress, steer or interrupt a turn, and respond to questions and approval requests.
- Review file changes in the panel’s diff view.
- Keep separate conversations open side by side in different panels.
- Ask a side question in a temporary chat with `/btw`, or use `/refer` to include recent turns from another conversation in your prompt.
- Fork from a completed turn or roll back the latest turn.
- Use Plan mode and Goals within a conversation.
- Adjust the model and permissions, check context and usage, and compact the conversation when needed.
- Use Obsidian secrets as environment variables for Codex.

## Manage conversations

- Search for a past conversation with **Open thread...** and resume where you left off.
- Use **Open threads view** to see which conversations are running or unread and to rename or archive them.
- Save a conversation as a Markdown note in your vault when archiving it, if you wish. You can restore archived conversations later.
- Start a temporary conversation without adding it to your history.

## Get started

1. Use Obsidian on desktop with a local vault where Codex can work. Install and authenticate the [Codex CLI](https://developers.openai.com/codex/cli/) first; the supported versions are listed under [Compatibility](#compatibility).
2. In Obsidian's Community plugins browser, search for **Codex Panel**, install it, and enable it. You can also visit the [Community plugin page](https://community.obsidian.md/plugins/codex-panel).
3. Open a note, then run **Codex Panel: Open panel** from the command palette or select the ribbon icon.
4. Try `@active Summarize this note and suggest the next three actions.`

The panel uses your existing Codex skills, MCP servers, and plugins.

If Obsidian cannot find `codex`, set **Settings → Codex Panel → Codex executable** to its absolute path, such as `/opt/homebrew/bin/codex`.

Use `/doctor` for CLI and connection diagnostics, `/reconnect` to reconnect to Codex, and `/help` for the current command list. Report problems or request features in [GitHub Issues](https://github.com/murashit/codex-panel/issues).

## Compatibility

| Key                               | Version   | Policy                                                                                           |
| --------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `manifest.minAppVersion`          | `1.14.4`  | Earliest Obsidian desktop version supported by the current source.                               |
| `codexAppServer.testedCliVersion` | `0.173.0` | Exact CLI patch used to generate and verify bindings; compatibility is tracked by minor version. |

Codex Panel depends on the experimental `codex app-server` API.

## Privacy and security

Notes and files you include in a prompt are passed to Codex as context. Codex enforces its sandbox and approval settings.

Linked secrets are available to the Codex app-server processes Panel starts and to any child processes that inherit those environment variables.

## License

Codex Panel is licensed under the [Apache License 2.0](LICENSE). The generated app-server TypeScript bindings come from OpenAI Codex CLI; see [NOTICE](NOTICE) for upstream attribution.
