// Asks the relay whether anything is listening on our own mailbox, from a throwaway key's own
// mailbox, so asking never takes that mailbox. The relay answers "offline" when nothing is, but it
// also counts a socket whose device lost its network as listening, for minutes: so whoever listens
// must answer a question too.
import {
  createEphemeralDeviceKey,
  createRendezvousClient,
  type RendezvousClient,
} from "@jarvis/platform";

/** "silent": the relay has a socket there, but nothing behind it answered. */
export type ProbeAnswer = "online" | "silent" | "offline" | "unknown";

export type RelayProbe = {
  ask(
    url: string,
    mbox: string,
    question: string,
    answers: (raw: string) => boolean,
  ): Promise<ProbeAnswer>;
  /** Sends `question` to whoever holds the mailbox and waits briefly for its answer; undefined
   *  when nobody does, or nothing came back. */
  handover(url: string, mbox: string, question: string): Promise<string | undefined>;
  close(): void;
};

const READY_MS = 10_000;
/** Under the client's send timeout: a later "offline" is silence, not the relay's answer. */
const NO_ANSWER_MS = 9_000;
const REPLY_MS = 4_000;

export function createRelayProbe(): RelayProbe {
  const key = createEphemeralDeviceKey();
  let socket: { url: string; client: RendezvousClient } | undefined;

  const close = (): void => {
    socket?.client.close();
    socket = undefined;
  };

  const ready = (client: RendezvousClient): Promise<boolean> =>
    new Promise((resolve) => {
      if (client.state().state === "ready") return resolve(true);
      const done = (ok: boolean): void => {
        clearTimeout(timer);
        off();
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), READY_MS);
      const off = client.onState((state) => {
        if (state === "ready") done(true);
        else if (state === "offline") done(false);
      });
    });

  const connected = (url: string): RendezvousClient => {
    if (socket?.url !== url || socket.client.state().state === "offline") {
      close();
      socket = { url, client: createRendezvousClient({ url, key }) };
    }
    return socket.client;
  };

  return {
    async handover(url, mbox, question) {
      try {
        const client = connected(url);
        if (!(await ready(client))) return undefined;
        let heard: (raw: string | undefined) => void = () => undefined;
        const reply = new Promise<string | undefined>((resolve) => {
          heard = resolve;
        });
        const off = client.onDeliver((raw, from) => {
          if (from === mbox) heard(raw);
        });
        const timer = setTimeout(() => heard(undefined), REPLY_MS);
        try {
          return (await client.send(mbox, question)) === "sent" ? await reply : undefined;
        } finally {
          clearTimeout(timer);
          off();
        }
      } catch {
        return undefined;
      }
    },
    async ask(url, mbox, question, answers) {
      let off: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const client = connected(url);
        if (!(await ready(client))) return "unknown";
        // A send that times out also reads "offline" but drops the socket: that is not the
        // relay's answer.
        let heard: (yes: boolean) => void = () => undefined;
        const reply = new Promise<boolean>((resolve) => {
          heard = resolve;
        });
        off = client.onDeliver((raw, from) => {
          if (from === mbox && answers(raw)) heard(true);
        });
        const asked = Date.now();
        const answer = await client.send(mbox, question);
        if (answer === "sent") {
          timer = setTimeout(() => heard(false), REPLY_MS);
          return (await reply) ? "online" : "silent";
        }
        return Date.now() - asked < NO_ANSWER_MS ? "offline" : "unknown";
      } catch {
        return "unknown";
      } finally {
        clearTimeout(timer);
        off?.();
      }
    },
    close,
  };
}
