import NativeCable, { type PhoneCableEvents } from "./src/PhoneCableModule";
import NativeModule, { type PhoneLinuxEvents } from "./src/PhoneLinuxModule";

export type { PhoneCableEvents, PhoneLinuxEvents };
export { NativeCable };
export default NativeModule;
