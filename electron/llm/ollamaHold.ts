/**
 * How long a model of the user's own Ollama stays in memory because of Natively.
 *
 * Every request to Ollama says for how long its model is kept (`keep_alive`). In a meeting
 * that is long: loading 5 to 9 GB takes 8 to 12 seconds, and the question that comes after
 * an hour of listening must not wait for it. Outside a meeting it is Ollama's own five
 * minutes. What was held for a meeting is given back five minutes after it, and at once when
 * the app quits or the user chooses another model.
 */

const IN_A_MEETING = '4h'; // not for ever: if the app is killed, Ollama gives it back by itself
const OTHERWISE = '5m';
const AFTER_A_MEETING_MS = 5 * 60_000;

/** `keep_alive: 0` with no messages: Ollama unloads the model, and loads nothing for it. */
async function unloadFromOllama(url: string, model: string): Promise<void> {
  await fetch(`${url}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [], keep_alive: 0 }),
    signal: AbortSignal.timeout(2_000),
  });
  console.log(`[OllamaHold] ${model} given back`);
}

export class OllamaHold {
  /** Model → the address it was loaded at; those whose last request said IN_A_MEETING. */
  private held = new Map<string, string>();
  private inMeeting = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly unload: (url: string, model: string) => Promise<void> = unloadFromOllama) {}

  /** What a request for this model says; called for every request. */
  keepAliveFor(url: string, model: string): string {
    if (this.inMeeting) {
      this.held.set(model, url);
      return IN_A_MEETING;
    }
    // This request ends the hold: Ollama counts its five minutes from here.
    this.held.delete(model);
    return OTHERWISE;
  }

  holds(model: string): boolean {
    return this.held.has(model);
  }

  get holding(): boolean {
    return this.held.size > 0;
  }

  /** A model is waiting to be given back. */
  get waiting(): boolean {
    return this.timer !== null;
  }

  meetingStarted(): void {
    this.inMeeting = true;
    this.stopWaiting();
  }

  meetingEnded(): void {
    this.inMeeting = false;
    this.stopWaiting();
    if (!this.holding) return;
    this.timer = setTimeout(() => { this.timer = null; void this.releaseNow(); }, AFTER_A_MEETING_MS);
    this.timer.unref?.();
  }

  /** Gives every held model back. Ollama may be gone already: that is no error. */
  async releaseNow(): Promise<void> {
    this.stopWaiting();
    const models = [...this.held];
    this.held.clear();
    await Promise.all(models.map(([model, url]) => this.unload(url, model).catch((): void => {})));
  }

  private stopWaiting(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
