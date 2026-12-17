/* ─────────────────────────────────────────────────────────────────────────
   Puts the pinned FFmpeg build in apps/api/bin/ffmpeg/ -- the tool that
   takes frames out of emailed TrackMan videos (trackman-video-frames.ts).

   Source: FFmpeg-Builds (formerly BtbN/FFmpeg-Builds), the builds linked
   from ffmpeg.org's download page. One dated build is pinned by SHA-256:
   a download that doesn't match is deleted, never run, and this fails.

   Runs in build:prod (Render) and before the dev server (`--dev`: problems
   only warn, so the dev server still starts offline). Already in place =
   nothing to do.

   Updating (every few months): pick a newer dated "autobuild-..." release
   with an nX.Y linux64-gpl .tar.xz + win64-gpl .zip pair, and copy the
   tag, both file names and both SHA-256s (the release's checksums.sha256)
   below. Then delete apps/api/bin/ffmpeg locally and re-run the tests.
   ───────────────────────────────────────────────────────────────────────── */
const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const RELEASE = 'autobuild-2026-12-16-13-58'; // FFmpeg 9.1 (n9.1-53-gc00b149001)
const BUILDS = {
  'linux-x64': {
    file: 'ffmpeg-n9.1-53-gc00b149001-linux64-gpl-9.1.tar.xz',
    sha256: '940f44aa4b756eabbb9c0787b835dfb038ce8241d84d8f411495d9bda5a2fa23',
    exe: 'ffmpeg',
  },
  'win32-x64': {
    file: 'ffmpeg-n9.1-53-gc00b149001-win64-gpl-9.1.zip',
    sha256: 'c678a19b29bf283f296604f8c0c2a03e948385fa0e1ebfcf7fb1b9d0b458f16f',
    exe: 'ffmpeg.exe',
  },
};
const BASE = `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/${RELEASE}/`;
const DIR = path.join(__dirname, '..', 'bin', 'ffmpeg');
const DEV = process.argv.includes('--dev');

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Download to `dest`, returning the file's SHA-256. */
async function download(url, dest) {
  /* 5 min per try: a stalled download must not hang the Render build. */
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(5 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  const hash = createHash('sha256');
  await pipeline(
    Readable.fromWeb(res.body),
    async function* (chunks) { for await (const c of chunks) { hash.update(c); yield c; } },
    fs.createWriteStream(dest),
  );
  return hash.digest('hex');
}

/** Take `member` out of `archive` into DIR. tar first; on Linux, Python's
 *  own tar/xz reader if tar can't (Render's machines list python3 but not
 *  xz, which GNU tar needs for .tar.xz). */
function unpack(archive, member) {
  const tar = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') // bsdtar: reads .zip
    : 'tar';
  const x = spawnSync(tar, ['-xf', archive, '-C', DIR, member], { stdio: 'inherit' });
  if (x.status === 0) return;
  if (process.platform !== 'win32') {
    console.warn(`[ffmpeg] tar couldn't unpack it (exit ${x.status ?? x.error?.message}) -- trying python3`);
    const py = spawnSync('python3', ['-c', [
      'import os, shutil, sys, tarfile',
      'archive, member, out = sys.argv[1:4]',
      'os.makedirs(os.path.dirname(out), exist_ok=True)',
      'with tarfile.open(archive, "r:xz") as t, open(out, "wb") as f:',
      '    shutil.copyfileobj(t.extractfile(member), f, 1 << 20)',
    ].join('\n'), archive, member, path.join(DIR, member)], { stdio: 'inherit' });
    if (py.status === 0) return;
  }
  throw new Error(`couldn't unpack ${path.basename(archive)} (tar exit ${x.status ?? x.error?.message})`);
}

async function main() {
  const build = BUILDS[`${process.platform}-${process.arch}`];
  if (!build) {
    console.warn(`[ffmpeg] no pinned build for ${process.platform}-${process.arch} -- emailed TrackMan videos can't be read here`);
    return;
  }
  const exe = path.join(DIR, build.exe);
  const stamp = path.join(DIR, 'BUILD');
  if (fs.existsSync(exe) && readText(stamp) === build.sha256) {
    console.log(`[ffmpeg] ${build.file} already in place`);
    return;
  }

  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(DIR, { recursive: true });
  const archive = path.join(DIR, build.file);
  console.log(`[ffmpeg] downloading ${build.file}`);
  let hash = '';
  for (let attempt = 1; ; attempt++) {
    try { hash = await download(BASE + build.file, archive); break; } catch (e) {
      if (attempt >= 3) throw e;
      console.warn(`[ffmpeg] ${e.message} -- trying again`);
      await sleep(3000 * attempt);
    }
  }
  if (hash !== build.sha256) {
    fs.rmSync(archive, { force: true });
    throw new Error(`${build.file} doesn't match its pinned SHA-256 (got ${hash}) -- deleted, not used`);
  }

  /* Only ffmpeg itself comes out of the archive (not ffprobe/ffplay/docs). */
  const top = build.file.replace(/\.(tar\.xz|zip)$/, '');
  const member = `${top}/bin/${build.exe}`;
  unpack(archive, member);
  fs.renameSync(path.join(DIR, member), exe);
  fs.rmSync(path.join(DIR, top), { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);

  const v = spawnSync(exe, ['-hide_banner', '-version'], { encoding: 'utf8', windowsHide: true });
  if (v.status !== 0 || !/^ffmpeg version/.test(v.stdout || '')) {
    throw new Error(`the unpacked ffmpeg doesn't run (${v.error?.message || (v.stderr || '').slice(0, 200)})`);
  }
  fs.writeFileSync(stamp, build.sha256);
  console.log(`[ffmpeg] ready: ${v.stdout.split('\n')[0]}`);
}

main().catch((e) => {
  console.error(`[ffmpeg] ${e.message || e}`);
  if (DEV) console.warn('[ffmpeg] dev server starting without it -- emailed TrackMan videos will show an error');
  process.exit(DEV ? 0 : 1);
});
