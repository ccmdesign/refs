import type { Embed } from "~~/core/embed.ts";

/**
 * Whether the YouTube or Vimeo player in `frame` has started moving. Until then
 * it draws a blank or a spinner, so the caller keeps the still in view.
 * Both players report over postMessage once asked to.
 */
export function usePlayerStarted(frame: Ref<HTMLIFrameElement | null>, embed: Ref<Embed | undefined>) {
  const started = ref(false);
  let asking: ReturnType<typeof setInterval> | undefined;

  function ask() {
    const message =
      embed.value?.provider === "vimeo"
        ? { method: "addEventListener", value: "playProgress" }
        : { event: "listening", id: "refs", channel: "widget" };
    frame.value?.contentWindow?.postMessage(JSON.stringify(message), "*");
  }

  function onMessage(e: MessageEvent) {
    if (!frame.value || e.source !== frame.value.contentWindow) return;
    let data: any;
    try {
      data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
    } catch {
      return;
    }
    const vimeoMoving = data?.event === "playProgress";
    const youtubeMoving = data?.event === "infoDelivery" && data.info?.playerState === 1;
    if (vimeoMoving || youtubeMoving) {
      started.value = true;
      stopAsking();
    }
  }

  function stopAsking() {
    if (asking) clearInterval(asking);
    asking = undefined;
  }

  function stop() {
    stopAsking();
    window.removeEventListener("message", onMessage);
  }

  watch(frame, (el) => {
    stop();
    started.value = false;
    if (!el) return;
    window.addEventListener("message", onMessage);
    // The player only listens once it has loaded, so keep asking until it answers.
    asking = setInterval(ask, 300);
  });
  onUnmounted(stop);

  return started;
}
