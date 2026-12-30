// The one way this app dials a computer: by name through the OS trust store, by address through
// the native socket that checks its pinned certificate. iPhone and iPad need their own named one
// (native-transport.ts), so nothing else may choose between them.
import { Platform } from "react-native";
import { clientPlatformFor } from "./client-platform";
import { iosNamedTransport, nativeTransport } from "./native-transport";
import { systemTransportFor } from "./system-transport";
import { createAppTransport } from "./trust-routing-transport";

export const computerTransport = createAppTransport(clientPlatformFor(Platform.OS), {
  pin: nativeTransport,
  system:
    Platform.OS === "ios" ? iosNamedTransport : systemTransportFor(clientPlatformFor(Platform.OS)),
});
