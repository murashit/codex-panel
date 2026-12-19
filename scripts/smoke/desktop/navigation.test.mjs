import { test } from "./fixtures.mjs";
import { checkNavigation } from "../desktop-ui.mjs";
test("navigates both thread lists by keyboard and pointer", async ({ conversation }) => {
  await checkNavigation(conversation.source);
});
