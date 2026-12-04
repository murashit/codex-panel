export class OwnerLifetime {
  private controller = new AbortController();

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  activate(): void {
    if (this.signal.aborted) this.controller = new AbortController();
  }

  dispose(): void {
    this.controller.abort();
  }
}
