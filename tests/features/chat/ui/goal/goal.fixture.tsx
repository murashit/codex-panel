import { vi } from "vitest";
import type { GoalPanelActions } from "../../../../../src/features/chat/ui/goal/goal";

export function actions(): GoalPanelActions {
  return {
    onSave: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onClear: vi.fn(),
    onStartEditing: vi.fn(),
    onCancelEditing: vi.fn(),
    onObjectiveDraftChange: vi.fn(),
    onObjectiveExpandedChange: vi.fn(),
  };
}
