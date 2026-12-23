import { onTestFinished, vi } from "vitest";

export function desktopNotifications() {
  const hasFocus = vi.fn(() => false);
  const show = vi.fn<(title: string, body: string) => void>();
  class Banner {
    static permission = "granted";
    onclick?: () => void;
    constructor(title: string, options: NotificationOptions) {
      show(title, options.body ?? "");
      banners.push(this);
    }
  }
  const banners: Banner[] = [];
  vi.stubGlobal("activeDocument", { hasFocus });
  vi.stubGlobal("Notification", Banner);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return { hasFocus, show, banners };
}
