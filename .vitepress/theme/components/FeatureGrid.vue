<script setup lang="ts">
import FeatureMedia from "./FeatureMedia.vue";
import chatClip from "../../../docs/media/clips/chat-thread-reply.mp4";
import dashboardClip from "../../../docs/media/clips/dashboard-orbit.mp4";
import prClip from "../../../docs/media/clips/pr-thread-turn-change.mp4";
import todoClip from "../../../docs/media/clips/todo-share-live-card.mp4";
import workspaceClip from "../../../docs/media/clips/workspace-tab-switching.mp4";
import chat from "../../../docs/media/shots/people-chat.webp";
import dashboard from "../../../docs/media/shots/dashboard-hero.webp";
import prThread from "../../../docs/media/shots/people-pr-thread.webp";
import taskCard from "../../../docs/media/shots/chat-shared-task-card-closeup.webp";
import todos from "../../../docs/media/shots/todos-today.webp";
import voice from "../../../docs/media/shots/landing-voice.webp";
import workspace from "../../../docs/media/shots/workspace-terminal.webp";

// The one place the landing's media is named. Stills live in
// docs/media/shots/, clips in docs/media/clips/. A tile with a clip plays it
// muted while visible; the still is its poster and the reduced-motion view.
const features = [
  {
    tag: "Agents",
    wide: true,
    title: "See every agent at once",
    img: dashboard,
    clip: dashboardClip,
    alt: "The Dashboard: agents orbiting the Jarvis core, provider capacity and running sessions.",
    body: "Each agent is a real process in a real terminal. The Dashboard shows what every one is doing, what your machine has left, and each provider's capacity before it resets.",
  },
  {
    tag: "Voice",
    title: "Just talk",
    img: voice,
    alt: "The Dashboard Conversation panel and Sessions list.",
    body: "⌥Space talks to Jarvis in English or Arabic. It matches what you say to your real projects and sessions, or sends your words straight to an agent.",
  },
  {
    tag: "Workspace",
    title: "The project, in one window",
    img: workspace,
    clip: workspaceClip,
    alt: "The Workspace: tabs and a Terminal with command blocks and a file sidebar.",
    body: "Editor, database client, API client, cluster browser and a terminal with command blocks, as tabs beside your agents.",
  },
  {
    tag: "People",
    title: "Chat & calls, peer-to-peer",
    img: chat,
    clip: chatClip,
    alt: "A direct message with a shared task card and a PR thread chip.",
    body: "Threads, files, voice notes, and voice, video and screen share for up to 4 people. A message to someone offline is delivered when you are both back online.",
  },
  {
    tag: "New in 0.3",
    isNew: true,
    title: "PR reviews: whose turn is it?",
    img: prThread,
    clip: prClip,
    alt: "A PR review thread showing the round and whose turn it is.",
    body: "PR threads track GitHub status, the review round and whose turn it is, with Waiting on me / Waiting on them filters.",
  },
  {
    tag: "New in 0.3",
    isNew: true,
    title: "Todos, linked to your sessions",
    img: todos,
    alt: "The Todos Today view with priorities, tags and due dates.",
    body: "Lists, sub-tasks, tags and a Today view, with each point linked to the agent sessions that work on it.",
  },
  {
    tag: "New in 0.3",
    isNew: true,
    title: "Share a todo into chat",
    img: taskCard,
    clip: todoClip,
    alt: "A shared todo card in chat, updating live.",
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
          <FeatureMedia :img="f.img" :clip="f.clip" :alt="f.alt" />
        </div>
      </div>
    </div>
  </section>
</template>
