<script setup lang="ts">
import chat from "../../../docs/media/site/chat.webp";
import dashboard from "../../../docs/media/site/dashboard.webp";
import prThread from "../../../docs/media/site/pr-thread.webp";
import taskCard from "../../../docs/media/site/task-card.webp";
import todos from "../../../docs/media/site/todos.webp";
import voice from "../../../docs/media/site/voice.webp";
import workspace from "../../../docs/media/site/workspace.webp";

// The one place the landing's screenshots are named. Replace the files in
// docs/media/site/ (same names) and nothing here changes.
const IMG = { dashboard, voice, workspace, chat, prThread, todos, taskCard };

const features = [
  {
    tag: "Agents",
    wide: true,
    title: "See every agent at once",
    img: IMG.dashboard,
    body: "Each agent is a real process in a real terminal. The Dashboard shows what every one is doing, what your machine has left, and each provider's capacity before it resets.",
  },
  {
    tag: "Voice",
    title: "Just talk",
    img: IMG.voice,
    body: "⌥Space talks to the brain in English or Arabic. It matches what you say to your real projects and sessions, or sends your words straight to an agent.",
  },
  {
    tag: "Workspace",
    title: "The project, in one window",
    img: IMG.workspace,
    body: "Editor, database client, API client, cluster browser and a Warp-style terminal, as tabs beside your agents.",
  },
  {
    tag: "People",
    title: "Chat & calls, peer-to-peer",
    img: IMG.chat,
    body: "Threads, files, voice notes, and voice, video and screen share for up to 4 people. Delivered even when they were offline.",
  },
  {
    tag: "New in 0.3",
    isNew: true,
    title: "PR reviews: whose turn is it?",
    img: IMG.prThread,
    body: "PR threads track GitHub status, the review round and whose turn it is, with Waiting on me / Waiting on them filters.",
  },
  {
    tag: "New in 0.3",
    isNew: true,
    title: "Todos, linked to your sessions",
    img: IMG.todos,
    body: "Lists, sub-tasks, tags and a Today view, with each point linked to the agent sessions that work on it.",
  },
  {
    tag: "New in 0.3",
    isNew: true,
    title: "Share a todo into chat",
    img: IMG.taskCard,
    body: "Assign it, hand it over, and watch status and sub-tasks update live for everyone in the chat.",
  },
];
</script>

<template>
  <section id="features">
    <div class="wrap">
      <div class="reveal">
        <div class="eyebrow">What it does</div>
        <h2>Everything your agents need,<br /><span class="grad">and everyone they work with.</span></h2>
        <p class="sub">One desktop app for the agents, the code around them, and the people on the project.</p>
      </div>
      <div class="features">
        <div v-for="f in features" :key="f.title" class="feat reveal" :class="{ wide: f.wide }">
          <div class="txt">
            <span class="tag" :class="{ new: f.isNew }">{{ f.tag }}</span>
            <h3>{{ f.title }}</h3>
            <p>{{ f.body }}</p>
          </div>
          <div class="shot"><img :src="f.img" alt="" loading="lazy" /></div>
        </div>
      </div>
    </div>
  </section>
</template>
