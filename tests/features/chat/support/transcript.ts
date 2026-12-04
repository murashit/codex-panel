import type { ThreadStreamItem } from "../../../../src/features/chat/domain/thread-stream/items";
import { ThreadTranscript } from "../../../../src/features/chat/domain/thread-stream/transcript";

export function transcriptFromItems(items: readonly ThreadStreamItem[]): ThreadTranscript {
  return items.reduce((history, item) => history.append(item), new ThreadTranscript());
}
