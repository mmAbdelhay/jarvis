// The texts are written for an Android phone. On an iPad "this phone" is an iPad, and what is said
// of Android is said of iOS by the text's own ".ios" twin (i18n.ts). Set once, by the app's start.

export type DeviceWords = { ios: boolean; pad: boolean };

let device: DeviceWords = { ios: false, pad: false };

export function setDeviceWords(next: DeviceWords): void {
  device = next;
}

export const onIos = (): boolean => device.ios;

const NOT_THIS = "(?<!\\b(?:android|another|other|first|second) )";
/** "Phone access" is a page's name on the computer. */
const PHONE = new RegExp(`${NOT_THIS}\\bphone\\b(?! access)`, "gi");

/** "This phone" as an iPad says it. */
export function deviceWords(language: "ar" | "en", text: string): string {
  if (!device.pad) return text;
  if (language === "en") return text.replace(PHONE, "iPad");
  return text
    .replaceAll("هذا الهاتف", "جهاز iPad هذا")
    .replaceAll("هاتفك", "جهاز iPad")
    .replaceAll("للهاتف", "لجهاز iPad")
    .replaceAll("الهاتف", "جهاز iPad");
}
