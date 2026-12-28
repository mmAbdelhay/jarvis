// The phone's secure random bytes; random-bytes.web.ts is the browser's.

import { uuid } from "expo-modules-core";
import { bytesFromUuids } from "./random-from-uuid";

export const secureRandomBytes = (length: number): Uint8Array => bytesFromUuids(length, uuid.v4);
