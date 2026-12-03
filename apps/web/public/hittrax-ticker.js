/* HitTrax capture fallback clock: posts a tick every `ms`. Worker timers keep
   running while the capture tab is covered by full-screen HitTrax, unlike the
   page's own timers. Only used where MediaStreamTrackProcessor is missing. */
let timer = null;
self.onmessage = (e) => {
  if (timer) clearInterval(timer);
  const ms = Math.max(100, Number(e.data && e.data.ms) || 333);
  timer = setInterval(() => self.postMessage(0), ms);
};
