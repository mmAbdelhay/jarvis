// First start: jarvisd writes its own default config, and this turns on what the app needs to
// reach it. Running it again changes nothing the user has, password included.

// Not 7717: with `adb reverse` or a forward, the laptop's bridge can answer on the phone's own
// 127.0.0.1:7717, and the app would be talking to the wrong machine.
export const PHONE_PORT = 7727;
/** Without a project the app can open no terminal, so nobody could sign in to GitHub or Claude. */
export const STARTER_PROJECT = "phone";
/** Up to 30 seconds for the bridge to come up on a slow phone. */
const BRIDGE_TRIES = 60;
const BRIDGE_WAIT_MS = 500;

/** The draft settings:save gets: the daemon's own config with the phone's bridge. */
export function withPhoneRemote(config) {
  return {
    ...config,
    remote: {
      ...config.remote,
      enabled: true,
      bindAddress: "127.0.0.1",
      port: PHONE_PORT,
      tailnet: { enabled: false, relay: false },
      web: { enabled: false },
    },
  };
}

/**
 * options.password: a string, or "generate". deps: connect() → control client, startDaemon() →
 * stop(), readConfigText() → string | undefined, parseYaml, randomPassword(),
 * createStarter() → the starter project's folder, sleep(ms).
 */
export async function setup(options, deps) {
  const created = deps.readConfigText() === undefined;
  let stop;
  let client = await deps.connect().catch(() => undefined);
  try {
    if (client === undefined) {
      stop = await deps.startDaemon();
      client = await deps.connect();
    }
    // Only a file with no `remote:` of its own: one the user changed, even to off, stays.
    const configured = deps.parseYaml(deps.readConfigText() ?? "")?.remote === undefined;
    const config = await client.invoke("settings:read", []);
    // Only with no project at all: one the user removed does not come back beside others.
    const starter = Object.keys(config.projects ?? {}).length === 0;
    if (configured || starter) {
      let draft = configured ? withPhoneRemote(config) : config;
      if (starter) draft = { ...draft, projects: { [STARTER_PROJECT]: deps.createStarter() } };
      const saved = await client.invoke("settings:save", [draft]);
      if (!saved.ok) throw failure("save-failed", `${saved.text} ${saved.detail}`);
    }

    let password = "missing";
    let generatedPassword;
    const hasPassword = async () =>
      (await client.invoke("remote:ownerStatus", [])).hasPassword === true;
    if (await hasPassword()) password = "kept";
    else if (options.password !== undefined) {
      const next = options.password === "generate" ? deps.randomPassword() : options.password;
      const set = () => client.invoke("remote:setOwnerPassword", [null, next]);
      let result = await set();
      // The daemon answers before its bridge is up, and until then it says there is no password
      // even when there is one: ask both again.
      for (let i = 0; i < BRIDGE_TRIES && !result.ok && result.code === "unavailable"; i++) {
        await deps.sleep(BRIDGE_WAIT_MS);
        if (await hasPassword()) break;
        result = await set();
      }
      if (!result.ok && (await hasPassword())) password = "kept";
      else if (!result.ok)
        throw failure("password-refused", `The password was refused: ${result.code}`);
      else {
        password = "set";
        if (options.password === "generate") generatedPassword = next;
      }
    }

    const { remote } = await client.invoke("settings:read", []);
    return {
      created,
      configured,
      remote: { enabled: remote.enabled, bindAddress: remote.bindAddress, port: remote.port },
      password,
      ...(starter ? { project: STARTER_PROJECT } : {}),
      ...(generatedPassword === undefined ? {} : { generatedPassword }),
    };
  } finally {
    client?.close();
    await stop?.();
  }
}

function failure(code, message) {
  return Object.assign(new Error(message.trim()), { code });
}
