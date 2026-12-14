// A contact's GitHub photo for a paired phone, served from this laptop's cache over the bridge
// (collab:photo) so the phone never contacts GitHub itself. The rules are collab-avatar.ts's:
// only the signed-in login and active contacts (photoAllowed), https to the allowlisted host,
// at most 256 KB, PNG/JPEG/WebP. The reply carries a revision (a hash of the photo); a phone that
// sends the revision it holds gets just `{ rev }` back while it is unchanged, so its cache is
// invalidated exactly when the contact's photo changes. Anything else is null: initials stay.
import { createHash } from "node:crypto";
import { type AvatarCache, avatarUrlForLogin, photoAllowed } from "./collab-avatar.js";

export type PhonePhoto = { rev: string; data?: string };

export type PhonePhotoDeps = {
  cache: Pick<AvatarCache, "get">;
  self(): string | undefined;
  contacts():
    | readonly { login: string; state: string }[]
    | Promise<readonly { login: string; state: string }[]>;
};

export function createPhonePhotos(deps: PhonePhotoDeps): {
  get(login: string, have: string | undefined, force?: boolean): Promise<PhonePhoto | null>;
} {
  return {
    async get(login, have, force) {
      try {
        if (!photoAllowed(login, deps.self(), await deps.contacts())) return null;
        const url = avatarUrlForLogin(login);
        if (url === undefined) return null;
        const data = await (force === true ? deps.cache.get(url, true) : deps.cache.get(url));
        if (data === undefined) return null;
        const rev = createHash("sha256").update(data).digest("hex").slice(0, 16);
        return have === rev ? { rev } : { rev, data };
      } catch {
        return null;
      }
    },
  };
}
