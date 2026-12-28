import native from "../../modules/phone-linux";
import { createPhoneLinux } from "./phone-linux";

export * from "./phone-linux";

/** The phone's own Linux; "unsupported" wherever it cannot run. */
export const phoneLinux = createPhoneLinux(native);
