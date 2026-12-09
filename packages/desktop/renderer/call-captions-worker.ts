// Beta 2 captions: the Whisper worker. A module worker on this computer; it loads the pinned
// speech model from the app's userData (a file:// URL given by main) and turns 16 kHz mono audio
// into text. It has no network: transformers.js is told remote models are off, and the CSP allows
// only 'self'. The audio it is given is dropped as soon as it has been transcribed.
//
// WASM, single thread, 8-bit weights. WebGPU was measured and left out: with these quantized
// weights it produced garbage and ran 15x slower than the CPU; fp16 weights would triple the
// download. (Measurements are in the commit message and the report.)
//
// Messages in:  { type: "init", rootUrl, model }
//               { type: "run", job, audio: Float32Array, lang: "ar" | "en" | "auto" }
// Messages out: { type: "ready" } | { type: "error", reason }
//               { type: "result", job, text } | { type: "failed", job }

type Ctx = {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage(m: unknown): void;
};
const ctx = self as unknown as Ctx;

type Asr = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<{ text?: unknown } | { text?: unknown }[]>;
let asr: Asr | undefined;

/** Whisper's language names for the wire codes we offer (anything else is left to detect). */
const LANGS: Record<string, string> = { ar: "arabic", en: "english" };

ctx.onmessage = (e: MessageEvent) => {
  const m = e.data as {
    type?: string;
    rootUrl?: string;
    model?: string;
    job?: number;
    audio?: Float32Array;
    lang?: string;
  };
  if (m.type === "init") void init(m.rootUrl ?? "", m.model ?? "");
  else if (m.type === "run" && typeof m.job === "number" && m.audio instanceof Float32Array)
    void run(m.job, m.audio, m.lang ?? "auto");
};

async function init(rootUrl: string, model: string): Promise<void> {
  try {
    const url = new URL("./vendor/captions/transformers.js", import.meta.url).href;
    const t = (await import(/* @vite-ignore */ url)) as {
      env: Record<string, unknown> & {
        backends: { onnx: { wasm: Record<string, unknown> } };
      };
      pipeline(task: string, model: string, options: Record<string, unknown>): Promise<Asr>;
    };
    t.env["allowRemoteModels"] = false;
    t.env["allowLocalModels"] = true;
    t.env["localModelPath"] = rootUrl;
    // The browser Cache API is not available on file://, and the model is already local.
    t.env["useBrowserCache"] = false;
    t.env.backends.onnx.wasm["wasmPaths"] = new URL("./vendor/captions/", import.meta.url).href;
    // No SharedArrayBuffer without cross-origin isolation, so one thread.
    t.env.backends.onnx.wasm["numThreads"] = 1;
    asr = await t.pipeline("automatic-speech-recognition", model, { device: "wasm", dtype: "q8" });
    ctx.postMessage({ type: "ready" });
  } catch {
    ctx.postMessage({ type: "error", reason: "load" });
  }
}

async function run(job: number, audio: Float32Array, lang: string): Promise<void> {
  if (asr === undefined) {
    ctx.postMessage({ type: "failed", job });
    return;
  }
  try {
    const language = LANGS[lang];
    const out = await asr(audio, {
      task: "transcribe",
      ...(language !== undefined ? { language } : {}),
      // Whisper stops itself on an utterance; the cap only guards a runaway loop.
      max_new_tokens: 200,
    });
    const first = Array.isArray(out) ? out[0] : out;
    ctx.postMessage({
      type: "result",
      job,
      text: typeof first?.text === "string" ? first.text : "",
    });
  } catch {
    ctx.postMessage({ type: "failed", job });
  }
}
