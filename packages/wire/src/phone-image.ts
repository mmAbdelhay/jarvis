// Settings → Phone access → "Set up a phone": what the laptop's window is told about the image it
// builds and the phone on the cable.
import type { CableInstallPhase, CablePart } from "./phone-cable.js";

export type PhoneImagePart = {
  name: CablePart["name"];
  version: string;
  downloadBytes: number;
  /** What goes over the cable. */
  packedBytes: number;
  unpackedBytes: number;
  /** Finished before and still here. */
  built: boolean;
};

export type PhonePartState =
  | { state: "waiting" }
  | { state: "downloading"; done: number; total: number }
  | { state: "building"; done: number; total: number }
  | { state: "ready"; bytes: number }
  /** `file` is the download nobody answered for; `offline` when nothing answered at all. */
  | { state: "failed"; file?: string; offline?: boolean; detail?: string };

export type PhoneSendState =
  | { step: "connecting" | "open-app" | "unplugged" }
  | { step: "asking"; model: string }
  | {
      step: "installing";
      part: CablePart["name"];
      phase: CableInstallPhase;
      done: number;
      total: number;
      installed: CablePart["name"][];
    }
  | { step: "ready" }
  | { step: "stopped"; why: PhoneSendProblem; detail?: string };

export type PhoneSendProblem =
  | "refused"
  | "cancelled"
  | "no-answer"
  | "app-too-old"
  | "no-linux"
  | "space"
  | "failed"
  | "gone"
  | "busy"
  | "unsupported"
  | "switch";

export type PhoneSetupView = {
  /** Empty: this Jarvis came without recipes, so it cannot build an image. */
  catalog: PhoneImagePart[];
  phones: { id: string; maker: string; model: string }[];
  build: {
    running: boolean;
    parts: { name: CablePart["name"]; state: PhonePartState }[];
    /** Bytes the laptop would need free. */
    noSpace?: number;
  };
  send?: PhoneSendState;
};
