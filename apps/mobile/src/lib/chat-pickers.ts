// The native pickers the chat's ＋ menu uses: photo library, camera, video clip (expo-image-picker)
// and any document (the app's existing document picker). Each returns the file in the app cache,
// or undefined when the person backs out; a refused permission throws PickDenied.
import * as ImagePicker from "expo-image-picker";
import { PickDenied, type UploadKind } from "./chat-upload";
import type { FilePicker, PickedFile } from "./document-picker";
import { nativeFilePicker } from "./file-picker";

function fromAsset(a: ImagePicker.ImagePickerAsset, fallback: string, type: string): PickedFile {
  return {
    uri: a.uri,
    name: a.fileName ?? fallback,
    contentType: a.mimeType ?? type,
    bytes: a.fileSize ?? 0,
  };
}

function imagePicker(source: "library" | "camera", media: "images" | "videos"): FilePicker {
  return {
    async pick() {
      const permission =
        source === "library"
          ? await ImagePicker.requestMediaLibraryPermissionsAsync()
          : await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) throw new PickDenied();
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: [media],
        quality: 0.85,
        allowsMultipleSelection: false,
      };
      const result =
        source === "library"
          ? await ImagePicker.launchImageLibraryAsync(options)
          : await ImagePicker.launchCameraAsync({ mediaTypes: [media], quality: 0.85 });
      const asset = result.canceled ? undefined : result.assets[0];
      if (asset === undefined) return undefined;
      return media === "images"
        ? fromAsset(asset, "photo.jpg", "image/jpeg")
        : fromAsset(asset, "video.mp4", "video/mp4");
    },
  };
}

export const CHAT_PICKERS: Record<Exclude<UploadKind, "voice">, FilePicker> = {
  photo: imagePicker("library", "images"),
  camera: imagePicker("camera", "images"),
  video: imagePicker("library", "videos"),
  file: nativeFilePicker,
};
