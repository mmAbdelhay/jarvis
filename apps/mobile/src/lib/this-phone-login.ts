// The password login of a pairing the app has just made and not yet stored, so the machine is
// added with its login and never asks for a password on the way in (as a join by name does).

import type { AuthTokens } from "@jarvis/wire";
import { parseTokens } from "./auth-session";
import type { Clock } from "./clock";
import type { Credential, Endpoint, RpcClient } from "./rpc-client";

export const LOGIN_LIMIT_MS = 30_000;

export function passwordLogin(
  client: Pick<RpcClient, "connect" | "disconnect" | "call" | "onState">,
  clock: Clock,
  endpoint: Endpoint,
  credential: Credential,
  password: string,
): Promise<AuthTokens | "refused" | "failed"> {
  return new Promise((resolve) => {
    let asked = false;
    let done = false;
    let unsubscribe = (): void => {};
    const finish = (result: AuthTokens | "refused" | "failed"): void => {
      if (done) return;
      done = true;
      clock.clearTimeout(timer);
      unsubscribe();
      client.disconnect();
      resolve(result);
    };
    const timer = clock.setTimeout(() => finish("failed"), LOGIN_LIMIT_MS);
    unsubscribe = client.onState((state) => {
      if (state === "unpaired" || state === "incompatible") {
        queueMicrotask(() => finish("failed"));
        return;
      }
      if ((state !== "locked" && state !== "open") || asked) return;
      asked = true;
      // Never call back into the client from inside its own notification.
      queueMicrotask(() => {
        client.call("auth:login", [{ password }]).then(
          (result) => {
            if (!result.ok) {
              const { error } = result;
              finish(error.kind === "remote" && error.code === "forbidden" ? "refused" : "failed");
              return;
            }
            finish(parseTokens(result.value) ?? "failed");
          },
          () => finish("failed"),
        );
      });
    });
    client.connect(endpoint, credential);
  });
}
