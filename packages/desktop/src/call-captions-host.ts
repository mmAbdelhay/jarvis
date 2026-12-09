// Beta 2 captions, main side: the speech model's download and caption translation, bound to the
// real disk and the user's own Claude access (main.ts passes the result to desktop-only.ts).
import { join } from "node:path";
import { claudeOneShot } from "@jarvis/platform";
import { createCaptionTranslator } from "./call-translate.js";
import type { TranslateResult } from "./call-translate.js";
import { createNodeWhisperModels } from "./whisper-model-node.js";
import type { ModelProgress, ModelStatus } from "./whisper-model.js";

export type CaptionsHost = {
  status(): Promise<ModelStatus>;
  download(): boolean;
  cancel(): void;
  delete(): Promise<void>;
  translate(input: unknown): Promise<TranslateResult>;
};

export function createCaptionsHost(deps: {
  userData: string;
  push(p: ModelProgress): void;
  log(token: string): void;
}): CaptionsHost {
  const models = createNodeWhisperModels(join(deps.userData, "models"), deps.push, deps.log);
  const translator = createCaptionTranslator({
    ask: async (o) => claudeOneShot(o),
    log: deps.log,
  });
  return {
    status: () => models.status(),
    download: () => models.download(),
    cancel: () => models.cancel(),
    delete: () => models.delete(),
    translate: (input) => translator.translate(input),
  };
}
