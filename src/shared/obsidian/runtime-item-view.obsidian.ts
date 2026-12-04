import { Component, ItemView } from "obsidian";

interface ViewSession {
  open(): void;
  close(): void | Promise<void>;
}

/** A workspace leaf can stay open across execution-runtime replacement. */
export abstract class RuntimeItemView<S extends ViewSession> extends ItemView {
  private opened = false;
  private attachment: { owner: Component; session: S } | null = null;
  protected get session() {
    return this.attachment?.session;
  }

  protected attachSession(create: (owner: Component) => S) {
    if (this.attachment) throw new Error(`${this.getViewType()} is already attached to an execution runtime.`);
    const owner = new Component();
    let session: S | undefined;
    try {
      this.addChild(owner);
      session = create(owner);
      this.attachment = { owner, session };
      if (this.opened) session.open();
      return true;
    } catch {
      this.attachment = null;
      void this.release(owner, session);
      return false;
    }
  }

  detachRuntime(): Promise<void> {
    const attachment = this.attachment;
    this.attachment = null;
    return attachment ? this.release(attachment.owner, attachment.session) : Promise.resolve();
  }

  private release(owner: Component, session?: S) {
    const done = (async () => {
      try {
        await session?.close();
      } catch {
        // A closing session may already have lost its runtime.
      }
    })();
    try {
      this.removeChild(owner);
    } catch {
      // Obsidian can already have removed this child.
    }
    return done;
  }

  override async onOpen() {
    if (this.opened) return;
    this.opened = true;
    this.session?.open();
  }
  override async onClose() {
    this.opened = false;
    await this.detachRuntime();
  }
}
