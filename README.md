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

In a chat panel, press **F6** to move between the toolbar, conversation controls and message box. Use the arrow keys to move between actions and through the thread list. In either thread list, **Enter** opens a conversation and **F2** renames it. Press **Esc** to cancel a rename or dismiss an archive confirmation.

## Get started

1. Use Obsidian on desktop with a local vault where Codex can work. Install and authenticate the [Codex CLI](https://developers.openai.com/codex/cli/) first; the supported versions are listed under [Compatibility](#compatibility).
2. In Obsidian's Community plugins browser, search for **Codex Panel**, install it, and enable it. You can also visit the [Community plugin page](https://community.obsidian.md/plugins/codex-panel).
3. Open a note, then run **Codex Panel: Open panel** from the command palette or select the ribbon icon.
4. Try `@active Summarize this note and suggest the next three actions.`

The panel uses your existing Codex skills, MCP servers, and plugins.

If Obsidian cannot find `codex`, set **Settings → Codex Panel → Codex executable** to its absolute path, such as `/opt/homebrew/bin/codex`.

Use `/doctor` for CLI and connection diagnostics, `/reconnect` to reconnect to Codex, and `/help` for the current command list. Report problems or request features in [GitHub Issues](https://github.com/murashit/codex-panel/issues).

## Compatibility

Codex Panel supports Obsidian desktop [1.14.4](manifest.json) and later. It uses the experimental Codex app-server API and tracks CLI compatibility by minor version. The bindings are generated and verified with Codex CLI [0.178.0](src/app-server/compatibility.json).

## Privacy and security

Notes and files you include in a prompt are passed to Codex as context. Codex enforces its sandbox and approval settings.

Linked secrets are available to the Codex app-server processes Panel starts and to any child processes that inherit those environment variables.

## License

Codex Panel is licensed under the [Apache License 2.0](LICENSE). The generated app-server TypeScript bindings come from OpenAI Codex CLI; see [NOTICE](NOTICE) for upstream attribution.
