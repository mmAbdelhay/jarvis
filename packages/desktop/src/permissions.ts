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
