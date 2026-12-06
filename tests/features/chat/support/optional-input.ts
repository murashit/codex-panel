import { userInputRequestFixture } from "../../../support/server-requests";
export function inputRequest(isBlocking = true) {
  return userInputRequestFixture(7, {
    isBlocking,
    questions: [
      {
        id: "direction",
        header: "Direction",
        question: "Which direction?",
        isOther: false,
        isSecret: false,
        options: [
          { label: "Left", description: "Go left" },
          { label: "Right", description: "Go right" },
        ],
      },
    ],
  });
}
