<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{ img: string; clip?: string; alt?: string }>();

// The clip only exists on the client, and only for people who have not asked
// for reduced motion; everyone else gets the still, which is also the poster.
const motion = ref(false);
const video = ref<HTMLVideoElement | null>(null);
let io: IntersectionObserver | undefined;

onMounted(() => {
  if (!props.clip) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (typeof IntersectionObserver === "undefined") return;
  motion.value = true;
  // The <video> is rendered on the next tick.
  requestAnimationFrame(() => {
    const el = video.value;
    if (!el) return;
    io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) void el.play().catch(() => undefined);
          else el.pause();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
  });
});

onBeforeUnmount(() => io?.disconnect());
</script>

<template>
  <div class="shot">
    <img :src="img" :alt="alt ?? ''" loading="lazy" />
    <video
      v-if="motion && clip"
      ref="video"
      :src="clip"
      :poster="img"
      muted
      loop
      playsinline
      preload="none"
      aria-hidden="true"
      tabindex="-1"
    ></video>
  </div>
</template>
