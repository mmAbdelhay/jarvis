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
      <div class="tour">
        <div class="video">
          <video ref="video" controls playsinline preload="none" :poster="poster" :src="launch" @play="started = true"></video>
          <button v-if="!started" class="play" type="button" aria-label="Play the 45-second tour" @click="play">
            <span></span>
          </button>
        </div>
        <div class="tour-txt">
          <div class="eyebrow">The tour</div>
          <h2>New in 0.2 and 0.3</h2>
          <ul>
            <li><b>Chat and calls</b> with the developers on your project, peer-to-peer. <em>0.2</em></li>
            <li><b>Agent rooms</b> where agents on the same project talk to each other. <em>0.2</em></li>
            <li><b>A phone app</b> with the same collaboration features, calls included. <em>0.2</em></li>
            <li><b>Todos</b> linked to your agent sessions, and shareable into a chat. <em>0.3</em></li>
            <li><b>PR review threads</b> that track the round and whose turn it is. <em>0.3</em></li>
          </ul>
          <p class="os">Watch the 45-second tour of Jarvis 0.3.</p>
        </div>
      </div>
    </div>
  </section>
</template>
