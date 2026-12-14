<script setup lang="ts">
import { ref } from "vue";
import poster from "../../../docs/media/site/poster.webp";
import launch from "../../../docs/media/site/launch.mp4";

const video = ref<HTMLVideoElement | null>(null);
const started = ref(false);

function play() {
  started.value = true;
  void video.value?.play();
}
</script>

<template>
  <section style="padding-top: 20px">
    <div class="wrap reveal">
      <div class="video">
        <video ref="video" controls playsinline preload="none" :poster="poster" :src="launch" @play="started = true"></video>
        <button v-if="!started" class="play" type="button" aria-label="Play the 45-second tour" @click="play">
          <span></span>
        </button>
      </div>
      <p class="os" style="text-align: center; margin-top: 14px">Watch the 45-second tour of Jarvis 0.3</p>
    </div>
  </section>
</template>
