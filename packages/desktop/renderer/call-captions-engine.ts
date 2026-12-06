// Beta 2 captions: the pure half of on-device speech to text. A segmenter turns the microphone's
// 16 kHz samples into utterances (a growing window for interim text, a closing one on a pause),
// and a pipeline runs them through a transcriber one at a time and turns the answers into
// caption segments for the call-extras data channel.
//
// Nothing here touches the network, a worker or the DOM, and no audio leaves this module except
// into the `transcribe` dependency (a worker on this computer). Audio is never stored: an
// utterance's samples are dropped as soon as it is final or capped.

import { cleanCaptionText, type ExtMessage } from "../src/call-ext.js";

export const SAMPLE_RATE = 16_000;
/** A frame of this many samples is judged speech or silence. */
export const FRAME = 1_600; // 100 ms
/** RMS at which a frame counts as speech, and below which it counts as quiet. */
export const VAD_ON = 0.015;
export const VAD_OFF = 0.008;
/** Speech must hold this many frames in a row to open an utterance. */
const START_FRAMES = 2;
/** Audio kept from before the speech was noticed, so the first word is not clipped. */
const PREROLL_FRAMES = 3;
/** This much quiet closes the utterance. */
export const END_SILENCE_MS = 700;
/** A new interim segment is asked for after this much more speech. */
export const INTERIM_MS = 1_800;
/** An utterance is closed by force after this long. */
export const MAX_UTTERANCE_MS = 25_000;
/** Shorter than this is a click or a cough, not words. */
export const MIN_UTTERANCE_MS = 400;

export type SegmentRequest = { id: number; final: boolean; audio: Float32Array };

export function rms(samples: ArrayLike<number>, from = 0, to = samples.length): number {
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / (to - from));
}

export type Segmenter = {
  /** Feeds samples; returns the requests this made due (usually none). */
  push(samples: Float32Array): SegmentRequest[];
  /** The mic was muted or captions turned off: closes any open utterance. */
  flush(): SegmentRequest[];
};

export function createSegmenter(firstId = 1): Segmenter {
  let nextId = firstId;
  let carry = new Float32Array(0);
  /** Frames of the open utterance. */
  let frames: Float32Array[] = [];
  let speaking = false;
  let loud = 0;
  let quiet = 0;
  let sinceInterim = 0;
  /** Loud frames in the open utterance (the pre-roll and the closing quiet do not count). */
  let spoke = 0;
  let id = 0;
  const preroll: Float32Array[] = [];

  const concat = (parts: Float32Array[]): Float32Array => {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const ms = (n: number): number => (n * FRAME * 1000) / SAMPLE_RATE;

  function close(out: SegmentRequest[]): void {
    // Trailing quiet is trimmed to a short tail; the utterance may be only a click.
    if (ms(spoke) >= MIN_UTTERANCE_MS) {
      const keep = frames.slice(0, frames.length - quiet + 2);
      out.push({ id, final: true, audio: concat(keep) });
    }
    frames = [];
    speaking = false;
    loud = 0;
    quiet = 0;
    sinceInterim = 0;
    spoke = 0;
  }

  function frame(f: Float32Array, out: SegmentRequest[]): void {
    const level = rms(f);
    if (!speaking) {
      if (level >= VAD_ON) loud++;
      else loud = 0;
      preroll.push(f);
      if (preroll.length > PREROLL_FRAMES + START_FRAMES) preroll.shift();
      if (loud >= START_FRAMES) {
        speaking = true;
        id = nextId++;
        frames = [...preroll];
        preroll.length = 0;
        quiet = 0;
        sinceInterim = frames.length;
        spoke = START_FRAMES;
      }
      return;
    }
    frames.push(f);
    if (level >= VAD_ON) spoke++;
    if (level < VAD_OFF) quiet++;
    else if (level >= VAD_ON) quiet = 0;
    else quiet++;
    sinceInterim++;
    if (ms(quiet) >= END_SILENCE_MS) {
      close(out);
      return;
    }
    if (ms(frames.length) >= MAX_UTTERANCE_MS) {
      close(out);
      return;
    }
    if (ms(sinceInterim) >= INTERIM_MS && quiet === 0) {
      sinceInterim = 0;
      out.push({ id, final: false, audio: concat(frames) });
    }
  }

  return {
    push(samples) {
      const out: SegmentRequest[] = [];
      let buf = samples;
      if (carry.length > 0) {
        const joined = new Float32Array(carry.length + samples.length);
        joined.set(carry);
        joined.set(samples, carry.length);
        buf = joined;
      }
      let at = 0;
      for (; at + FRAME <= buf.length; at += FRAME) frame(buf.slice(at, at + FRAME), out);
      carry = buf.slice(at);
      return out;
    },
    flush() {
      const out: SegmentRequest[] = [];
      if (speaking) close(out);
      carry = new Float32Array(0);
      preroll.length = 0;
      loud = 0;
      return out;
    },
  };
}

/** Whisper's habits on near-silence: bracketed sounds and a few stock phrases are not speech. */
export function isNoise(text: string): boolean {
  const t = text.trim();
  if (t === "") return true;
  if (/^[\p{P}\p{S}\s]+$/u.test(t)) return true;
  if (/^[[(*♪].*[\])*♪]$/u.test(t) && t.length < 40) return true;
  return false;
}

export type Transcriber = (audio: Float32Array, lang: string) => Promise<string>;

export type PipelineDeps = {
  transcribe: Transcriber;
  /** Sends one caption segment to the other people (the data channel). */
  send(m: Extract<ExtMessage, { t: "cap" }>): void;
  /** What the speaker says: "ar", "en" or "auto" (the wire's `lang`; auto sends the detected one when known). */
  lang(): string;
  /** My own line, for my own caption bar. */
  onOwn?(m: Extract<ExtMessage, { t: "cap" }>): void;
  /** The pipeline gave up (the model failed to run). */
  onFail?(): void;
};

export type Pipeline = {
  /** Audio in: segments out through `send`. */
  feed(samples: Float32Array): void;
  /** Closes the open utterance (mute / off) and drops the rest. */
  stop(): void;
  /** Captions turned off or the call over: nothing more is sent, queued audio is dropped. */
  dispose(): void;
  /** A queued or running job count, for tests. */
  pending(): number;
};

/**
 * Jobs run one at a time. While one runs, a newer interim replaces an older waiting interim, and a
 * final replaces its utterance's waiting interim and is never dropped; a late interim for an
 * utterance already finalized is discarded.
 */
export function createPipeline(deps: PipelineDeps): Pipeline {
  const seg = createSegmenter();
  let running = false;
  let waiting: SegmentRequest[] = [];
  let finalized = 0;
  let stopped = false;
  let failures = 0;

  function enqueue(r: SegmentRequest): void {
    if (r.final) waiting = waiting.filter((w) => w.id !== r.id);
    else waiting = waiting.filter((w) => w.final);
    waiting.push(r);
    void pump();
  }

  async function pump(): Promise<void> {
    if (running || stopped) return;
    const job = waiting.shift();
    if (job === undefined) return;
    running = true;
    try {
      const lang = deps.lang();
      const text = cleanCaptionText(await deps.transcribe(job.audio, lang));
      failures = 0;
      if (stopped) return;
      if (job.id <= finalized && !job.final) return;
      if (job.final) finalized = Math.max(finalized, job.id);
      if (isNoise(text)) return;
      const m = {
        t: "cap" as const,
        id: job.id,
        final: job.final,
        text,
        lang: lang === "auto" ? "auto" : lang,
      };
      deps.onOwn?.(m);
      deps.send(m);
    } catch {
      failures++;
      if (failures >= 3) {
        stopped = true;
        deps.onFail?.();
      }
    } finally {
      running = false;
      void pump();
    }
  }

  return {
    feed(samples) {
      if (stopped) return;
      for (const r of seg.push(samples)) enqueue(r);
    },
    stop() {
      for (const r of seg.flush()) if (r.final) enqueue(r);
      // Queued interims are stale now; finals still run so the last words are not lost.
      waiting = waiting.filter((w) => w.final);
    },
    dispose() {
      stopped = true;
      waiting = [];
      seg.flush();
    },
    pending: () => waiting.length + (running ? 1 : 0),
  };
}
