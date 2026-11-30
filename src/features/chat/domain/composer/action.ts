export interface ComposerActionState {
  readonly action: "send" | "steer" | "interrupt" | "cancel-web";
  readonly actionDisabled: boolean;
  readonly inputReadOnly: boolean;
}
