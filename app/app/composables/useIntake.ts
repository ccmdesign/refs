export const BOARD_DRAG_TYPE = "application/x-refs-board";

export function useIntake(
  boardPath: Ref<string | undefined>,
  onAdded?: () => void | Promise<void>,
) {
  const dragging = ref(false);
  const status = ref("");

  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  function flash(msg: string) {
    status.value = msg;
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(() => {
      status.value = "";
    }, 4000);
  }

  async function submitFiles(files: FileList | File[]) {
    const list = [...files];
    if (!list.length) return;
    const fd = new FormData();
    for (const f of list) fd.append("file", f);
    if (boardPath.value) fd.append("board", boardPath.value);
    const res = await $fetch<{ results: { id: string; duplicate: boolean }[] }>("/api/add", {
      method: "POST",
      body: fd,
    });
    const dupes = res.results.filter((r) => r.duplicate);
    if (dupes.length) {
      flash("Already in library, added to this board");
    }
    await onAdded?.();
    return res;
  }

  async function submitUrl(url: string, media?: string) {
    const res = await $fetch<{ results: { id: string; duplicate: boolean }[] }>("/api/add", {
      method: "POST",
      body: { url, board: boardPath.value, media },
    });
    if (res.results.some((r) => r.duplicate)) {
      flash("Already in library, added to this board");
    }
    await onAdded?.();
    return res;
  }

  // Shows why an add failed (wrong type, video over the size cap) instead of failing silently.
  async function guarded(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err: any) {
      flash(err?.data?.statusMessage || err?.statusMessage || "Could not add");
    }
  }

  // A dragged link list can hold several lines and # comments.
  function firstLine(text: string) {
    return text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
  }

  // The picture or video inside a dragged link. The link alone names only the page around it.
  function draggedMedia(html: string): string | undefined {
    if (!html) return undefined;
    const doc = new DOMParser().parseFromString(html, "text/html");
    const el = doc.querySelector("video[src], video source[src], img[src]");
    const src = el?.getAttribute("src") ?? "";
    return /^https?:\/\//i.test(src) ? src : undefined;
  }

  function onDragEnter(e: DragEvent) {
    if (e.dataTransfer?.types.includes("Files")) dragging.value = true;
  }

  function onDragLeave(e: DragEvent) {
    if (e.relatedTarget === null) dragging.value = false;
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging.value = false;
    const dt = e.dataTransfer;
    if (!dt) return;
    // Drags that start inside the app (a board in the sidebar, a tile) are not intake.
    if (dt.types.includes(BOARD_DRAG_TYPE)) return;
    const url = firstLine(dt.getData("text/uri-list") || dt.getData("text/plain"));
    if (url && url.startsWith(window.location.origin)) return;
    if (url && /^https?:\/\//i.test(url)) {
      const media = draggedMedia(dt.getData("text/html"));
      await guarded(() => submitUrl(url, media));
      return;
    }
    if (dt.files?.length) {
      const files = [...dt.files];
      await guarded(() => submitFiles(files));
    }
  }

  async function onPaste(e: ClipboardEvent) {
    const t = e.target as HTMLElement | null;
    if (t?.closest("input, textarea, select")) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/") || item.type.startsWith("video/")) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await guarded(() => submitFiles([file]));
          return;
        }
      }
    }
    const text = e.clipboardData?.getData("text")?.trim();
    if (text && /^https?:\/\//i.test(text)) {
      e.preventDefault();
      await guarded(() => submitUrl(text));
    }
  }

  onMounted(() => {
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("dragover", (ev) => ev.preventDefault());
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
  });

  onUnmounted(() => {
    window.removeEventListener("dragenter", onDragEnter);
    window.removeEventListener("dragleave", onDragLeave);
    window.removeEventListener("drop", onDrop);
    window.removeEventListener("paste", onPaste);
  });

  return { dragging, status, submitFiles, submitUrl, flash };
}
