# Collaboration

Collaboration lets you connect Jarvis to other people by their GitHub identity.
You sign in with GitHub, create an invite link, send it to someone, and when
they paste it into their own Jarvis it checks the invite against your public
GitHub account. This page covers the identity and invite part: signing in,
invites and contacts. It does not share any project, session or file.

## Set it up once

Jarvis never holds a client secret, so it uses GitHub's device flow with an
OAuth App you register yourself.

1. On GitHub, go to **Settings → Developer settings → OAuth Apps → New OAuth
   App**. Any name and homepage URL will do; the callback URL is not used, but
   the form requires one.
2. After creating it, tick **Enable Device Flow** on the app's page and save.
3. Copy the app's **Client ID**. Do not generate a client secret; Jarvis does
   not use one.
4. Add the id to `~/.config/jarvis/jarvis.yaml`:

   ```yaml
   collab:
     githubClientId: Ov23liXXXXXXXXXXXXXX
   ```

5. Restart Jarvis. The client id is read once at startup, so a change to it
   only takes effect after a restart.

Until the id is set, Settings → Collaboration shows "Add collab.githubClientId
to jarvis.yaml".

## Using it

In **Settings → Collaboration**:

- **Sign in with GitHub** shows a short code. Enter it at
  `github.com/login/device`, approve the app, and Jarvis shows `@your-login`
  with your key fingerprint once the key is published.
- **Create invite link** makes a `jarvis://invite#…` link that expires in 7
  days. Send it to the person you want to connect with.
- **Add someone**: paste a link you received and press **Check**. Jarvis asks
  GitHub whether the key that signed the invite really belongs to that login,
  and shows "@login — verified on GitHub ✓" or says plainly why it can't
  trust it. **Add** puts them in your contacts as pending. In this version nothing is
  sent to the other person yet, so the contact stays pending until a later
  update delivers the request.
- **Contacts** lists everyone, with **Remove** and **Block**.

## What is published to GitHub

Signing in asks for two permissions, `read:user` and `write:ssh_signing_key`.
Jarvis creates a keypair on this machine and uploads only the **public** half,
as an SSH *signing* key (not an authentication key: it cannot be used to log in
or push) titled `Jarvis <hostname> <8 chars>`, where the last part is the
first 8 hex characters of this device's mailbox id (an internal identifier, not
the fingerprint). Invites are signed with the private half, and anyone
checking an invite fetches your public signing keys from GitHub to verify it.

## Where the data lives

| What | Where |
|---|---|
| Device key (private) | `~/.config/jarvis/collab/device-key.pem`, mode 0600 |
| GitHub token | `~/.config/jarvis/collab/github-token.json`, mode 0600 |
| Contacts and issued invites | `~/.config/jarvis/collab.db` (next to `jarvis.yaml`, not inside `collab/`) |

Signing out deletes the token. The device key stays so the same key is reused
the next time you sign in.

## Revoking a device

Each Jarvis install has its own key. To cut one off, delete its key on GitHub:
**Settings → SSH and GPG keys → Signing keys**, then delete the entry titled
`Jarvis <hostname> <8 chars>`. If you have several Jarvis keys, match the one
whose fingerprint equals the `SHA256:…` shown next to your login in Settings →
Collaboration; GitHub lists the same fingerprint beside each key. Invites that device issued stop verifying
within about 10 minutes (or right after restarting the checking Jarvis, since
Jarvis caches GitHub's key list for 10 minutes; Check and Add always re-read it); anyone who pastes one sees "This invite's key isn't on @login's
GitHub account any more." To revoke the OAuth App's access to your account as
well, remove it under **Settings → Applications → Authorized OAuth Apps**.
