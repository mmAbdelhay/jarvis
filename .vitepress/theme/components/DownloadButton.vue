<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

const RELEASES = "https://github.com/mmAbdelhay/jarvis/releases/latest";
const API = "https://api.github.com/repos/mmAbdelhay/jarvis/releases/latest";

type Os = "macOS" | "Linux" | "Android" | "other";

interface Asset {
  name: string;
  browser_download_url: string;
}

const href = ref(RELEASES);
const os = ref<Os>("other");
const version = ref("");

function detectOs(): Os {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const hint = `${nav.userAgentData?.platform ?? ""} ${navigator.userAgent}`.toLowerCase();
  // Android reports "Linux" too, so it is tested first.
  if (hint.includes("android")) return "Android";
  if (hint.includes("mac")) return "macOS";
  if (hint.includes("linux") || hint.includes("x11")) return "Linux";
  return "other";
}

const PICK: Record<Exclude<Os, "other">, (name: string) => boolean> = {
  macOS: (n) => n.endsWith("-arm64.dmg"),
  Linux: (n) => n.endsWith(".AppImage"),
  Android: (n) => n.startsWith("jarvis-mobile-") && n.endsWith(".apk"),
};

const label = computed(() => {
  if (os.value === "other" || !version.value) return "Download";
  return `Download for ${os.value} · ${version.value}`;
});

onMounted(async () => {
  const detected = detectOs();
  if (detected === "other") return;
  try {
    const res = await fetch(API, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const release = (await res.json()) as { tag_name?: string; assets?: Asset[] };
    const asset = release.assets?.find((a) => PICK[detected](a.name));
    if (!asset || !release.tag_name) return;
    href.value = asset.browser_download_url;
    version.value = release.tag_name.replace(/^(?!v)/, "v");
    os.value = detected;
  } catch {
    // Keep the plain link to the releases page.
  }
});
</script>

<template>
  <div class="dl">
    <a class="btn primary" :href="href">{{ label }}</a>
    <a class="dl-other" :href="RELEASES">Other downloads</a>
  </div>
</template>
