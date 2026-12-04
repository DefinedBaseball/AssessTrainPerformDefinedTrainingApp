/* Warn before uploading a video below 720p.

   The iPhone file picker's "Take Video" records at 360p, and old phone
   clips can be tiny too -- they upload fine but look blurry on the profile
   and the TV. Reading the size only loads the file's header (metadata), so
   it's quick even for big clips. A file the browser can't read (e.g. HEVC
   on some desktops) is let through without a warning. */

export const MIN_VIDEO_SHORT_SIDE = 720;

/** Width x height of a video file, or null when the browser can't tell. */
export function probeVideoSize(file: File, timeoutMs = 5000): Promise<{ width: number; height: number } | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let done = false;
    const finish = (r: { width: number; height: number } | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    v.onloadedmetadata = () => finish(v.videoWidth && v.videoHeight ? { width: v.videoWidth, height: v.videoHeight } : null);
    v.onerror = () => finish(null);
    v.src = url;
  });
}

/** Ask before uploading any file below 720p (shortest side, so a 720x1280
 *  portrait clip counts as 720p). True = go ahead (nothing low, or the user
 *  chose to upload anyway); false = the user cancelled. */
export async function confirmVideoQuality(files: File[]): Promise<boolean> {
  const videos = files.filter((f) => f && (f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|avi|mkv)$/i.test(f.name)));
  if (!videos.length) return true;
  const sizes = await Promise.all(videos.map((f) => probeVideoSize(f)));
  const low = videos
    .map((f, i) => ({ f, s: sizes[i] }))
    .filter((x) => x.s && Math.min(x.s.width, x.s.height) < MIN_VIDEO_SHORT_SIDE);
  if (!low.length) return true;
  const list = low.slice(0, 6).map((x) => `• ${x.f.name} (${x.s!.width}×${x.s!.height})`).join('\n');
  const more = low.length > 6 ? `\n• and ${low.length - 6} more` : '';
  const which = videos.length === 1 ? 'This video is' : `${low.length} of ${videos.length} videos ${low.length === 1 ? 'is' : 'are'}`;
  return window.confirm(
    `${which} below 720p and will look blurry:\n\n${list}${more}\n\n`
    + 'On an iPhone, record with the Camera app (or Record video in the app) instead of "Take Video" in the file picker.\n\n'
    + 'Upload anyway?',
  );
}
