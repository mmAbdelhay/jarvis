// What a people-chat notification says (beta 5). With "Show message previews in notifications"
// on (collab.messagePreviews, the default), the sender's name and a short plain preview
// ("Mohamed Gaber: iknow", "… : 🎤 Voice message"); a phone's push carries it only when the
// push settings allow details (remote.push.includeProjectNames). Otherwise the fixed lines.
export type ChatNotifyKind = "message" | "mention" | "file";

export function chatNotification(
  login: string,
  info: { name?: string; preview: string; conv?: string; thread?: string } | undefined,
  kind: ChatNotifyKind,
  opts: { previews: boolean; pushDetails: boolean },
): { body: string; pushBody: string } {
  const plain =
    kind === "file"
      ? `@${login} wants to send you a file`
      : kind === "mention"
        ? `@${login} mentioned you`
        : `@${login} sent you a message`;
  if (!opts.previews || info === undefined || info.preview.trim() === "") {
    return { body: plain, pushBody: plain };
  }
  const name = info.name?.replace(/[\r\n]+/g, " ").trim();
  const who = name !== undefined && name !== "" ? name : `@${login}`;
  const body =
    kind === "mention" ? `${who} mentioned you: ${info.preview}` : `${who}: ${info.preview}`;
  return { body, pushBody: opts.pushDetails ? body : plain };
}
