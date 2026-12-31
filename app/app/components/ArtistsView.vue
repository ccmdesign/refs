<script setup lang="ts">
import type { ArtistData } from "../types";

const { data: boards, refresh: refreshBoards } = useBoards();
const handoff = useHandoff();

const artists = ref<ArtistData[] | null>(null);
async function refresh() {
  artists.value = (await $fetch<{ artists: ArtistData[] }>("/api/artists")).artists;
}
onMounted(refresh);

const status = ref("");
let clearTimer: ReturnType<typeof setTimeout> | undefined;
function flash(msg: string, sticky = false) {
  status.value = msg;
  if (clearTimer) clearTimeout(clearTimer);
  if (!sticky) clearTimer = setTimeout(() => (status.value = ""), 5000);
}

function errorText(err: any, fallback: string): string {
  return err?.data?.statusMessage || fallback;
}

// Adding: type a link, paste one anywhere, or drop one anywhere.
const linkText = ref("");

async function add(url: string): Promise<boolean> {
  flash("Adding…", true);
  try {
    const res = await $fetch<{ artist: ArtistData; duplicate: boolean }>("/api/artists", {
      method: "POST",
      body: { url },
    });
    flash(res.duplicate ? `${res.artist.name} is already here` : `Added ${res.artist.name}`);
    await Promise.all([refresh(), refreshBoards()]);
    return true;
  } catch (err) {
    flash(errorText(err, "Could not add"));
    return false;
  }
}

async function submitLink() {
  const url = linkText.value.trim();
  if (url && (await add(url))) linkText.value = "";
}

const dragging = ref(false);
// A drag that starts on this page (an artist's own link) is not an add.
let ownDrag = false;

function carriesLink(e: DragEvent) {
  return !ownDrag && !!e.dataTransfer?.types.some((t) => t === "text/uri-list" || t === "text/plain");
}
function onDragStart() {
  ownDrag = true;
}
function onDragEnd() {
  ownDrag = false;
}
function onDragEnter(e: DragEvent) {
  if (carriesLink(e)) dragging.value = true;
}
function onDragLeave(e: DragEvent) {
  if (e.relatedTarget === null) dragging.value = false;
}
function onDragOver(e: DragEvent) {
  e.preventDefault();
}
async function onDrop(e: DragEvent) {
  e.preventDefault();
  dragging.value = false;
  if (ownDrag) return;
  const dt = e.dataTransfer;
  const lines = (dt?.getData("text/uri-list") || dt?.getData("text/plain") || "").split(/\r?\n/);
  const url = lines.map((l) => l.trim()).find((l) => /^https?:\/\//i.test(l));
  if (url) await add(url);
  else flash("Drop a link to an artist's site or profile");
}
async function onPaste(e: ClipboardEvent) {
  if ((e.target as HTMLElement | null)?.closest("input, textarea, select")) return;
  const text = e.clipboardData?.getData("text")?.trim();
  if (text && /^https?:\/\/\S+$/i.test(text)) {
    e.preventDefault();
    await add(text);
  }
}

const listeners: [string, (e: any) => void][] = [
  ["dragstart", onDragStart],
  ["dragend", onDragEnd],
  ["dragenter", onDragEnter],
  ["dragleave", onDragLeave],
  ["dragover", onDragOver],
  ["drop", onDrop],
  ["paste", onPaste],
];
onMounted(() => listeners.forEach(([name, fn]) => window.addEventListener(name, fn)));
onUnmounted(() => {
  listeners.forEach(([name, fn]) => window.removeEventListener(name, fn));
  if (clearTimer) clearTimeout(clearTimer);
});

const editing = ref<string | null>(null);
const confirming = ref<string | null>(null);
const draft = reactive({ name: "", note: "", tags: "" });

function startEdit(a: ArtistData) {
  confirming.value = null;
  editing.value = a.id;
  Object.assign(draft, { name: a.name, note: a.note ?? "", tags: (a.tags ?? []).join(", ") });
}

async function saveEdit(id: string) {
  try {
    await $fetch(`/api/artists/${id}`, { method: "PATCH", body: { ...draft } });
    editing.value = null;
    await refresh();
  } catch (err) {
    flash(errorText(err, "Could not save"));
  }
}

async function remove(a: ArtistData) {
  try {
    await $fetch(`/api/artists/${a.id}`, { method: "DELETE" });
    confirming.value = null;
    flash(`Moved ${a.name} to the trash`);
    await Promise.all([refresh(), refreshBoards()]);
  } catch (err) {
    flash(errorText(err, "Could not delete"));
  }
}

function where(a: ArtistData): string {
  if (a.platform === "Website") return a.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return a.handle ? `${a.platform} · ${a.handle}` : a.platform;
}
</script>

<template>
  <div class="app-shell">
    <AppSidebar
      v-if="boards"
      :tree="boards.tree"
      :all-count="boards.allCount"
      :unsorted-count="boards.unsortedCount"
      :artist-count="boards.artistCount"
      current-kind="artists"
      @refresh="refreshBoards"
    />
    <div v-else class="app-sidebar" />
    <div class="rule-v" />
    <main class="main">
      <header class="titlebar header-row">
        <h1 class="view-title">
          Artists
          <span class="title-count tone-muted tabular">{{ artists?.length ?? 0 }}</span>
        </h1>
        <div class="header-controls cluster" data-push="end">
          <button
            type="button"
            class="agent-button"
            title="Copy a prompt that hands this roster to an agent"
            @click="handoff.copy({ artists: '1' })"
          >
            {{ handoff.label.value }}
          </button>
          <cm-theme-toggle>
            <button type="button" class="theme-toggle" aria-label="Dark mode" aria-pressed="false" title="Dark mode">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.2" /><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor" /></svg>
            </button>
          </cm-theme-toggle>
        </div>
      </header>

      <form class="artist-add" @submit.prevent="submitLink">
        <input
          v-model="linkText"
          type="text"
          inputmode="url"
          autocomplete="off"
          placeholder="Paste or drop a link: a website, Instagram, Behance, Dribbble…"
          aria-label="Link to an artist's site or profile"
        />
        <button type="submit" class="button" :disabled="!linkText.trim()">Add</button>
      </form>

      <p v-if="artists && !artists.length" class="empty tone-muted">
        No artists yet. Drop a link to someone's site or profile.
      </p>

      <ul v-if="artists?.length" class="artist-list" role="list">
        <li v-for="a in artists" :key="a.id" class="artist">
          <a class="artist-picture" :href="a.url" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true">
            <img v-if="a.image" :src="`/artist-image/${a.id}`" alt="" loading="lazy" />
            <span v-else class="display">{{ [...a.name][0]?.toUpperCase() }}</span>
          </a>

          <form v-if="editing === a.id" class="artist-edit" @submit.prevent="saveEdit(a.id)" @keydown.esc="editing = null">
            <input v-model="draft.name" type="text" aria-label="Name" placeholder="Name" />
            <input v-model="draft.note" type="text" aria-label="Note" placeholder="Why they are worth following" />
            <input v-model="draft.tags" type="text" aria-label="Tags" placeholder="Tags, comma-separated" />
            <div class="cluster" data-space="2xs">
              <button type="submit" class="button">Save</button>
              <button type="button" class="button" data-variant="quiet" @click="editing = null">Cancel</button>
            </div>
          </form>

          <template v-else>
            <div class="artist-text">
              <a class="artist-name" :href="a.url" target="_blank" rel="noopener">{{ a.name }}</a>
              <span class="tone-muted">{{ where(a) }}</span>
              <p v-if="a.note">{{ a.note }}</p>
              <p v-else-if="a.description" class="artist-description tone-muted">{{ a.description }}</p>
              <div v-if="a.tags?.length" class="cluster" data-space="2xs">
                <span v-for="t in a.tags" :key="t" class="chip">{{ t }}</span>
              </div>
            </div>
            <div class="artist-actions cluster" data-space="2xs">
              <template v-if="confirming === a.id">
                <span>Move to trash?</span>
                <button type="button" class="button" data-variant="quiet" @click="remove(a)">Delete</button>
                <button type="button" class="button" data-variant="quiet" @click="confirming = null">Cancel</button>
              </template>
              <template v-else>
                <button type="button" class="button" data-variant="quiet" :aria-label="`Edit ${a.name}`" @click="startEdit(a)">Edit</button>
                <button type="button" class="button" data-variant="quiet" :aria-label="`Delete ${a.name}`" @click="confirming = a.id">Delete</button>
              </template>
            </div>
          </template>
        </li>
      </ul>
    </main>
    <div class="drop-overlay" :class="{ active: dragging }" />
    <p v-if="status" class="status-line" role="status">{{ status }}</p>
  </div>
</template>
