<script setup lang="ts">
import { withBase } from "vitepress";
</script>

<template>
  <section style="padding-top: 20px">
    <div class="wrap">
      <div class="reveal"><div class="eyebrow">Get started</div><h2>Running in five minutes.</h2></div>
      <div class="steps reveal">
        <div class="step"><h3>Download</h3><p>Get the app for macOS or Linux and the APK for Android from the latest release.</p></div>
        <div class="step"><h3>Follow the welcome wizard</h3><p>It checks and installs what Jarvis needs, finds your projects, and sets up the mic and voice.</p></div>
        <div class="step">
          <h3>Start an agent</h3>
          <p>
            Open a project, start Claude Code, and press <code>⌥Space</code> to talk.
            <a class="grad" :href="withBase('/docs/guide/installation')">First 30 minutes →</a>
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
