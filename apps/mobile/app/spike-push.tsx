// SPIKE (throwaway): jarvis://spike-push?apiKey=&appId=&projectId=&senderId=&pushKey=
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import JarvisPush from "../modules/jarvis-push";

export default function SpikePush() {
  const p = useLocalSearchParams<Record<string, string>>();
  const [out, setOut] = useState("starting");
  useEffect(() => {
    if (!JarvisPush) return setOut("no native module");
    try {
      if (p.pushKey) JarvisPush.setPushKey(p.pushKey);
      const ok = JarvisPush.initFirebase(p.apiKey, p.appId, p.projectId, p.senderId);
      JarvisPush.getFcmToken().then(
        (tk) => setOut(`init=${ok} token ok (see logcat)`),
        (e) => setOut(`init=${ok} token error ${String(e)}`),
      );
    } catch (e) {
      setOut(String(e));
    }
  }, [p.apiKey, p.appId, p.projectId, p.senderId, p.pushKey]);
  return (
    <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
      <Text style={{ color: "#fff" }}>{out}</Text>
    </View>
  );
}
