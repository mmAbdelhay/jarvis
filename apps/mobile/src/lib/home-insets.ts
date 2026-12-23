/** Home's top inset. On a phone the status-bar height is a fixed backdrop
 *  above the ScrollView (so the title scrolls under it, never behind the
 *  status bar); wide layouts have the shell's own top bar. */
export function homeTopInsets(
  wide: boolean,
  top: number,
): { backdrop: number; contentTop: number } {
  return { backdrop: wide ? 0 : Math.max(0, top), contentTop: 0 };
}
