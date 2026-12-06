export type Key = "showToolbar" | "newConversationsEphemeral";
const completed = { codexPath: "external-codex", showToolbar: false, newConversationsEphemeral: true };
export function expectedPreferences() {
  return [completed, completed];
}
