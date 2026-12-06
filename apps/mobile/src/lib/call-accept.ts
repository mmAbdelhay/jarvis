// "Accept" on an incoming-call notification opens /call?accept=<call id>: the call screen accepts
// that call once it is ringing here. Anything else (no param, another id, already handled) does
// nothing, so a stale notification can never answer a different call.
export function callToAccept(
  param: string | undefined,
  incoming: readonly { call: string }[],
  handled: ReadonlySet<string>,
): string | undefined {
  if (param === undefined || param === "" || handled.has(param)) return undefined;
  return incoming.some((c) => c.call === param) ? param : undefined;
}
