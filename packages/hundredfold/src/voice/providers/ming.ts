/** The Ming server (`ming_server.py`), which speaks the OpenAI-compatible provider's shape. */
import type { TtsSynthesisOptions } from "../provider.js";
import { OpenAiCompatibleTtsProvider } from "./openai-compatible.js";

export class MingTtsProvider extends OpenAiCompatibleTtsProvider {
  override readonly id = "ming";
  protected override readonly who = "the Ming server";
  private lastTurn: Promise<void> = Promise.resolve();

  protected override extras({ tone }: TtsSynthesisOptions): Record<string, string> {
    return tone ? { emotion: tone } : {};
  }

  /**
   * One sentence at a time, in the order they were asked for. The server makes one at a time too, and takes whichever
   * reaches it first: when a whole reply arrives at once, its first two sentences are asked for together, and the first
   * would sometimes wait seconds for the second to be made.
   */
  override async *synthesize(text: string, options: TtsSynthesisOptions): AsyncGenerator<Buffer> {
    const before = this.lastTurn;
    let finish = (): void => undefined;
    this.lastTurn = new Promise((resolve) => { finish = resolve; });
    try {
      await before;
      if (!options.signal.aborted) yield* super.synthesize(text, options);
    } finally {
      finish();
    }
  }
}
