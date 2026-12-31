<script setup lang="ts">
import { embedOf, playerUrl } from "~~/core/embed.ts";
import type { RefListItem } from "../types";

const props = defineProps<{
  item: RefListItem;
  columns: number;
  viewBoardPath?: string;
  selected?: boolean;
  selecting?: boolean;
}>();

const emit = defineEmits<{ open: []; select: [range: boolean]; press: [e: PointerEvent] }>();

// Once anything is selected, a click on a tile selects instead of opening.
function onClick(e: MouseEvent) {
  if (props.selecting || e.metaKey || e.ctrlKey || e.shiftKey) emit("select", e.shiftKey);
  else emit("open");
}

const dpr = import.meta.client ? window.devicePixelRatio || 1 : 1;
// Rounded up to a 200px step so the thumbnail cache is not filled with near-identical sizes.
const thumbW = computed(() => {
  const grid = import.meta.client ? window.innerWidth - 260 : 1200;
  return Math.max(200, Math.ceil((grid / props.columns) * dpr / 200) * 200);
});

const embed = computed(() => embedOf(props.item.ref));
const isLink = computed(() => !props.item.ref.file && !!props.item.ref.url && !embed.value);

const host = computed(() => {
  const u = props.item.ref.url ?? props.item.ref.source;
  if (!u) return "";
  try {
    return new URL(u).hostname;
  } catch {
    return u;
  }
});

// Links from sites such as Pinterest are titled with a bare id; the site's name says more.
const linkName = computed(() => {
  const title = props.item.ref.title?.trim() ?? "";
  return /^[\da-f-]*$/i.test(title) ? host.value : title;
});

const aspectStyle = computed(() => {
  const w = props.item.ref.width;
  const h = props.item.ref.height;
  if (w && h) return { aspectRatio: `${w} / ${h}` };
  return {};
});

const viaBoardLabel = computed(() => {
  const via = props.item.viaBoard;
  const root = props.viewBoardPath;
  if (!via || !root || via === root) return "";
  const prefix = `${root}/`;
  if (via.startsWith(prefix)) return via.slice(prefix.length);
  return via;
});

const isVideo = computed(() => props.item.ref.kind === "video");
// No poster (ffmpeg missing): the video element shows its own first frame instead.
const posterFailed = ref(false);
const hovering = ref(false);
const reducedMotion = import.meta.client
  ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
  : false;
const playing = computed(() => isVideo.value && hovering.value && !reducedMotion);

// GIFs show their first frame until hovered. Ones added before "animated" was recorded count as moving.
const isGif = computed(() => {
  const r = props.item.ref;
  return r.animated ?? (r.file ?? "").toLowerCase().endsWith(".gif");
});
const gifPlaying = computed(() => isGif.value && hovering.value && !reducedMotion);
const gifReady = ref(false);

// YouTube and Vimeo load a whole player, so wait for a real hover, not a pointer passing by.
const embedPlaying = ref(false);
const embedFrame = ref<HTMLIFrameElement | null>(null);
const embedStarted = usePlayerStarted(embedFrame, embed);
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
watch(hovering, (on) => {
  if (hoverTimer) clearTimeout(hoverTimer);
  if (on && embed.value && !reducedMotion) {
    hoverTimer = setTimeout(() => (embedPlaying.value = true), 250);
  } else {
    embedPlaying.value = false;
  }
  if (!on) gifReady.value = false;
});
onUnmounted(() => hoverTimer && clearTimeout(hoverTimer));

const badge = computed(() => {
  if (isVideo.value) return `▶ ${durationLabel.value}`;
  if (embed.value) return `▶ ${embed.value.provider === "youtube" ? "YouTube" : "Vimeo"}`;
  return isGif.value ? "GIF" : "";
});

const durationLabel = computed(() => {
  const d = props.item.ref.duration;
  if (!d) return "Video";
  const s = Math.round(d);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
});
</script>

<template>
  <article
    class="tile"
    :class="{ selected, selecting }"
    :data-ref-id="item.ref.id"
    @click="onClick"
    @pointerdown="emit('press', $event)"
  >
    <button
      type="button"
      class="tile-check"
      :aria-pressed="selected"
      :aria-label="selected ? 'Deselect' : 'Select'"
      @click.stop="emit('select', $event.shiftKey)"
    />
    <div v-if="isLink" class="tile-wrap tile-link">
      <span v-if="item.key" class="tile-key">KEY</span>
      <img
        v-if="item.ref.poster"
        class="tile-cover"
        :src="`/thumb/${item.ref.id}?w=${thumbW}`"
        :style="aspectStyle"
        alt=""
        loading="lazy"
        draggable="false"
      />
      <div class="host">{{ linkName }}</div>
      <div class="url">{{ item.ref.poster ? host : item.ref.url }}</div>
    </div>
    <div
      v-else
      class="tile-wrap"
      :class="{ 'tile-pending': (isVideo || embed) && !item.ref.width }"
      :style="aspectStyle"
      @pointerenter="hovering = true"
      @pointerleave="hovering = false"
    >
      <span v-if="item.key" class="tile-key">KEY</span>
      <video
        v-if="isVideo && (playing || posterFailed)"
        class="tile-video"
        :src="playing ? `/file/${item.ref.id}` : `/file/${item.ref.id}#t=0.1`"
        :autoplay="playing"
        :preload="playing ? 'auto' : 'metadata'"
        muted
        loop
        playsinline
        disablepictureinpicture
        draggable="false"
        :aria-label="item.ref.title || item.ref.id"
      />
      <img
        v-if="!(isVideo || embed) || !posterFailed"
        v-show="!playing && !(gifPlaying && gifReady)"
        :src="`/thumb/${item.ref.id}?w=${thumbW}`"
        :alt="item.ref.title || item.ref.id"
        loading="lazy"
        draggable="false"
        @error="posterFailed = isVideo || !!embed"
      />
      <div v-else-if="embed" class="tile-no-still">{{ item.ref.title || item.ref.url }}</div>
      <img
        v-if="gifPlaying"
        v-show="gifReady"
        :src="`/file/${item.ref.id}`"
        alt=""
        draggable="false"
        @load="gifReady = true"
      />
      <iframe
        v-if="embed && embedPlaying"
        ref="embedFrame"
        class="tile-embed"
        :class="{ ready: embedStarted }"
        :src="playerUrl(embed, 'preview')"
        title=""
        tabindex="-1"
        aria-hidden="true"
        allow="autoplay; encrypted-media"
        referrerpolicy="strict-origin-when-cross-origin"
      />
      <span v-if="badge" class="tile-video-badge">{{ badge }}</span>
    </div>
    <p v-if="viaBoardLabel" class="tile-via tone-muted">{{ viaBoardLabel }}</p>
    <p v-if="item.boardNote || item.ref.note" class="tile-note">
      {{ item.boardNote || item.ref.note }}
    </p>
  </article>
</template>
