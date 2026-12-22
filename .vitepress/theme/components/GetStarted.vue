<script setup lang="ts">
import { withBase } from "vitepress";
</script>

<template>
  <section style="padding-top: 20px">
    <div class="wrap">
      <div class="reveal"><div class="eyebrow">Get started</div><h2>Running in five minutes.</h2></div>
      <div class="steps reveal">
        <div class="step"><h3>Download</h3><p>Get the app for macOS (Apple Silicon) or Linux and the APK for Android from the latest release. Windows runs from source.</p></div>
        <div class="step"><h3>Follow the welcome wizard</h3><p>It checks and installs what Jarvis needs, finds your projects, and sets up the mic and voice.</p></div>
        <div class="step">
          <h3>Start an agent</h3>
          <p>
            Type or say “start claude on acme…”. Press <code>⌥Space</code> to talk.
            <a class="grad" :href="withBase('/docs/start/first-30-minutes')">First 30 minutes →</a>
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
