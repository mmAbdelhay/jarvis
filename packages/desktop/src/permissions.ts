/** `mediaArmed`: a click in the Jarvis window armed the camera or microphone
 *  for exactly the kinds requested (call-media.ts). Without it a call can't
 *  open them, and nothing else in this session may. */
export function decidePermission(
  permission: string,
  isJarvisWindow: boolean,
  mediaArmed = false,
): boolean {
  if (permission === "geolocation") return isJarvisWindow;
  if (permission === "media") return isJarvisWindow && mediaArmed;
  return true;
}

/**
 * The session's permission *check* (navigator.permissions, device labels): the camera and
 * microphone only while armed, screen capture only while a picked source waits, both only for
 * the Jarvis window. Everything else keeps Electron's default (allowed).
 */
export function decidePermissionCheck(
  permission: string,
  isJarvisWindow: boolean,
  call: { mediaArmed: boolean; picking: boolean },
): boolean {
  if (permission === "media") return isJarvisWindow && call.mediaArmed;
  if (permission === "display-capture") return isJarvisWindow && call.picking;
  return decidePermission(permission, isJarvisWindow);
}
