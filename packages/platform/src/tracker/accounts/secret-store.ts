/** Where pasted tokens live. Jarvis backs it with a 0600 file (`createFileSecretStore`). */
export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const profileTokenKey = (profileId: string): string => `profile-token:${profileId}`;

/** In-memory store for tests. */
export const createMemorySecretStore = (initial: Record<string, string> = {}): SecretStore => {
  const secrets = new Map(Object.entries(initial));
  return {
    get: (key) => Promise.resolve(secrets.get(key)),
    set: (key, value) => {
      secrets.set(key, value);
      return Promise.resolve();
    },
    delete: (key) => {
      secrets.delete(key);
      return Promise.resolve();
    },
  };
};
