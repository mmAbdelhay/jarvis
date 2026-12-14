<script setup lang="ts">
import { withBase } from "vitepress";
import { ref } from "vue";
import { useReveal } from "../composables/useReveal";
import DownloadButton from "./DownloadButton.vue";
import FeatureGrid from "./FeatureGrid.vue";
import GetStarted from "./GetStarted.vue";
import HeroCore from "./HeroCore.vue";
import HowItWorks from "./HowItWorks.vue";
import LaunchVideo from "./LaunchVideo.vue";
import SecurityStrip from "./SecurityStrip.vue";

const root = ref<HTMLElement | null>(null);
useReveal(root);
</script>

<template>
  <div ref="root" class="lp">
    <header class="hero">
      <div class="wrap">
        <div>
          <a class="pill" :href="withBase('/CHANGELOG')"><b>NEW</b> Jarvis 0.3: Todos, shared tasks &amp; PR review threads →</a>
          <h1>Your coding agents.<br />Your team.<br /><span class="grad">One app.</span></h1>
          <p class="lead">
            Jarvis runs your Claude Code and Codex agents in real terminals, puts the work around them in one
            window, and connects you and your agents with the developers on your project: chat, calls, rooms and
            shared todos.
          </p>
          <div class="cta">
            <DownloadButton />
            <a class="btn ghost" :href="withBase('/docs/start/what-is-jarvis')">Read the docs</a>
          </div>
          <div class="os">Free &amp; open source · macOS (Apple Silicon) · Linux · Android</div>
        </div>
        <HeroCore />
      </div>
    </header>
    <LaunchVideo />
    <FeatureGrid />
    <HowItWorks />
    <SecurityStrip />
    <GetStarted />
    <section class="final">
      <div class="wrap reveal">
        <h2>Bring your agents and your team<br /><span class="grad">into one place.</span></h2>
        <div class="cta">
          <DownloadButton />
          <a class="btn ghost" href="https://github.com/mmAbdelhay/jarvis">Star on GitHub</a>
        </div>
        <p class="os">Free &amp; open source · MIT licence</p>
      </div>
    </section>
  </div>
</template>
