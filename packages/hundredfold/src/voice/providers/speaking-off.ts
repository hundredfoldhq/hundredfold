/** The speaking half of a config that has none to speak with: the call listens, and replies stay as text. */
import { VOICE_OUTPUT_SAMPLE_RATE } from "../../shared/gateway-events.js";
import type { TtsProvider, VoiceProviderStatus } from "../provider.js";

export class SpeakingOffTtsProvider implements TtsProvider {
  readonly sampleRate = VOICE_OUTPUT_SAMPLE_RATE;
  readonly defaultVoice = "";

  constructor(readonly id: string, readonly off: string) {}

  status(): VoiceProviderStatus {
    return { available: false, reason: this.off };
  }

  synthesize(): AsyncGenerator<Buffer> {
    throw new Error(this.off);
  }
}
