// Records the resolver's tab to a video file, with its music. The browser asks which tab to share
// (this one is offered first); the file downloads when the recording stops.

/** Container and codecs, best first: MP4 where the browser records it, WebM otherwise. */
const TYPES = [
  ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'mp4'],
  ['video/mp4;codecs=avc1,opus', 'mp4'],
  ['video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'webm'],
  ['video/webm', 'webm'],
];

let recorder = null;

export const isRecording = () => recorder?.state === 'recording';

/**
 * Starts recording the tab, with the tracks of `audio` (a MediaStream, or null for none), into a
 * file `name`.mp4 (or .webm). `onStop(fileName)` runs once the file is saved. Throws when the
 * browser cannot record or the person declines to share the tab (a NotAllowedError).
 */
export async function startRecording({ audio, name, onStop }) {
  const type = globalThis.MediaRecorder && TYPES.find(([t]) => MediaRecorder.isTypeSupported(t));
  if (!type || !navigator.mediaDevices?.getDisplayMedia) throw new Error('this browser cannot record the screen');
  const [mimeType, ext] = type;
  const screen = await navigator.mediaDevices.getDisplayMedia({
    // At the page's full size in device pixels, which the capture otherwise need not keep.
    video: {
      displaySurface: 'browser', frameRate: { ideal: 60 },
      width: { ideal: Math.round(innerWidth * devicePixelRatio) }, height: { ideal: Math.round(innerHeight * devicePixelRatio) },
    },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    surfaceSwitching: 'exclude',
  });
  const stream = new MediaStream([...screen.getVideoTracks(), ...(audio ? audio.getAudioTracks() : [])]);
  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 16_000_000, audioBitsPerSecond: 192_000 });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    for (const t of screen.getTracks()) t.stop();
    const file = `${name}.${ext}`;
    const url = URL.createObjectURL(new Blob(chunks, { type: mimeType.split(';')[0] }));
    const a = Object.assign(document.createElement('a'), { href: url, download: file });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    recorder = null;
    onStop?.(file);
  };
  // Stopping the sharing from the browser's own bar ends the recording too.
  screen.getVideoTracks()[0].addEventListener('ended', stopRecording);
  rec.start(1000);
  recorder = rec;
}

export function stopRecording() {
  if (isRecording()) recorder.stop();
}
