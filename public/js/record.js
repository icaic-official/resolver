// Records the resolver's tab to a video file, with its music. The browser asks which tab to share
// (this one is offered first); the file downloads when the recording stops.
//
// Where the browser has WebCodecs with H.264 (Chrome and Edge), the file is one that PowerPoint
// and the players of Windows and macOS take as it is: a plain MP4 with its index at the front,
// H.264 at a constant 60 frames a second and no larger than 1920x1080, AAC sound. The frames are
// encoded here, each given its place on a fixed clock (a missing one is the one before it again),
// and the file is written here too (the MP4 writer at the end of this file). Elsewhere the
// browser's own MediaRecorder writes what it can: a fragmented MP4 or a WebM, at a frame rate
// that varies, which a presentation may need converted.

const FPS = 60;
const MAX_W = 1920, MAX_H = 1080; // H.264 level 4.2 goes no further at 60 frames a second
const VIDEO_BPS = 12_000_000, AUDIO_BPS = 192_000;

/** H.264 at level 4.2, best profile first: High, Main, Constrained Baseline (the software encoder's). */
const AVC = ['avc1.64002A', 'avc1.4D402A', 'avc1.42E02A'];

/** MediaRecorder's container and codecs, best first: MP4 where the browser records it, WebM otherwise. */
const TYPES = [
  ['video/mp4;codecs=avc1.64002A,mp4a.40.2', 'mp4'],
  ['video/mp4;codecs=avc1.64002A', 'mp4'],
  ['video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'webm'],
  ['video/webm', 'webm'],
];

let recorder = null; // { stop() } while recording

export const isRecording = () => !!recorder;

/**
 * Starts recording the tab, with the tracks of `audio` (a MediaStream, or null for none), into a
 * file `name`.mp4 (or .webm). `onStop(fileName)` runs once the file is saved. Throws when the
 * browser cannot record or the person declines to share the tab (a NotAllowedError).
 */
export async function startRecording({ audio, name, onStop }) {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('this browser cannot record the screen');
  const screen = await navigator.mediaDevices.getDisplayMedia({
    // The tab scaled by the browser to fit 1920x1080, its shape kept: a size every player takes,
    // and a quarter of the pixels of a Retina screen to capture and encode, so fewer frames are lost.
    video: { displaySurface: 'browser', frameRate: { ideal: FPS, max: FPS }, width: { max: MAX_W }, height: { max: MAX_H }, cursor: 'never' },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    surfaceSwitching: 'exclude',
  });
  const video = screen.getVideoTracks()[0];
  const sound = audio?.getAudioTracks()[0] ?? null;
  let stopped = false;
  const save = (blob, ext) => {
    video.stop();
    const file = `${name}.${ext}`;
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: file });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    onStop?.(file);
  };
  let rec;
  try {
    rec = await encodeMp4(video, sound) ?? mediaRecorder(video, sound);
  } catch (err) {
    video.stop();
    throw err;
  }
  recorder = {
    stop() {
      if (stopped) return;
      stopped = true;
      recorder = null;
      rec.stop().then(([blob, ext]) => save(blob, ext), (err) => { video.stop(); onStop?.(null, err); });
    },
  };
  // Stopping the sharing from the browser's own bar ends the recording too.
  video.addEventListener('ended', stopRecording);
}

export function stopRecording() {
  recorder?.stop();
}

/** The browser's own recorder: { stop() } resolving to the file's [blob, extension]. */
function mediaRecorder(video, sound) {
  const type = globalThis.MediaRecorder && TYPES.find(([t]) => MediaRecorder.isTypeSupported(t));
  if (!type) throw new Error('this browser cannot record the screen');
  const [mimeType, ext] = type;
  const chunks = [];
  const rec = new MediaRecorder(new MediaStream(sound ? [video, sound] : [video]), { mimeType, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise((resolve) => { rec.onstop = () => resolve([new Blob(chunks, { type: mimeType.split(';')[0] }), ext]); });
  rec.start(1000);
  return { stop() { if (rec.state !== 'inactive') rec.stop(); return done; } };
}

/** The first of the H.264 configurations that this browser encodes, in hardware if it can; or null. */
async function avcConfig(width, height) {
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
    for (const codec of AVC) {
      const config = { codec, width, height, framerate: FPS, bitrate: VIDEO_BPS, bitrateMode: 'variable', latencyMode: 'quality', hardwareAcceleration, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* not this one */ }
    }
  }
  return null;
}

/**
 * Encodes the tracks with WebCodecs into a plain MP4 at a constant frame rate: { stop() } resolving
 * to the file's [blob, 'mp4']; or null where the browser cannot (no WebCodecs, no H.264 encoder,
 * or no AAC encoder for the sound), and the MediaRecorder is to be used.
 */
async function encodeMp4(video, sound) {
  if (!globalThis.VideoEncoder || !globalThis.MediaStreamTrackProcessor || (sound && !globalThis.AudioEncoder)) return null;
  const s = video.getSettings();
  if (!(await avcConfig((s.width || MAX_W) & ~1, (s.height || MAX_H) & ~1))) return null;
  const aac = (sampleRate, numberOfChannels) => ({ codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate: AUDIO_BPS });
  if (sound) {
    try { if (!(await AudioEncoder.isConfigSupported(aac(48000, 2))).supported) return null; } catch { return null; }
  }

  const TICK = 1e6 / FPS; // a frame, in the microseconds of WebCodecs
  let failed = null;
  const fail = (err) => { failed ??= err; };
  const frames = [], sounds = []; // the encoded samples: { data, key }
  let videoInfo = null, soundInfo = null;

  // The picture. Frame n of the file is the tab n / 60 s after its first frame: a frame of the
  // capture goes to the place nearest its own time, a place that none came for (the tab stood
  // still, or a frame was lost) has the frame before it again, and a second frame for one place
  // is left out. So the file's clock is exact however the frames came.
  const venc = new VideoEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description) videoInfo ??= meta.decoderConfig;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      frames.push({ data, key: chunk.type === 'key' });
    },
    error: fail,
  });
  let width = 0, height = 0, first = null, next = 0, last = null, lastAt = 0;
  const put = (frame) => {
    // Cut to the encoder's (even) size where the frame has it, scaled by the encoder otherwise.
    const fits = frame.codedWidth >= width && frame.codedHeight >= height && frame.codedWidth - width < 2 && frame.codedHeight - height < 2;
    const f = new VideoFrame(frame, { timestamp: Math.round(next * TICK), duration: Math.round(TICK), ...(fits ? { visibleRect: { x: 0, y: 0, width, height } } : {}) });
    venc.encode(f, { keyFrame: next % (2 * FPS) === 0 });
    f.close();
    next++;
  };
  const vreader = new MediaStreamTrackProcessor({ track: video }).readable.getReader();
  const pictures = (async () => {
    for (;;) {
      const { value: frame, done } = await vreader.read();
      if (done) break;
      if (failed) { frame.close(); continue; }
      try {
        if (first === null) {
          width = frame.displayWidth & ~1; height = frame.displayHeight & ~1;
          const config = await avcConfig(width, height);
          if (!config) throw new Error('no H.264 encoder for this size');
          venc.configure(config);
          first = frame.timestamp;
        }
        const n = Math.round((frame.timestamp - first) / TICK);
        // Late for its place, or the encoder is behind: left out, and shown at the next place if no frame comes for it.
        if (n >= next && venc.encodeQueueSize <= 6) {
          while (next < n) put(last);
          put(frame);
        }
        last?.close();
        last = frame;
        lastAt = performance.now();
      } catch (err) { frame.close(); fail(err); }
    }
  })();

  // The sound, from the picture's first frame on, without a gap: the file's sound runs on the
  // count of its samples, so a time the track gave nothing for is filled with silence.
  let aenc = null, areader = null, voices = null;
  if (sound) {
    aenc = new AudioEncoder({
      output(chunk, meta) {
        if (meta?.decoderConfig?.description) soundInfo.description ??= meta.decoderConfig.description;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        sounds.push({ data, key: true });
      },
      error: fail,
    });
    areader = new MediaStreamTrackProcessor({ track: sound }).readable.getReader();
    let from = null, count = 0;
    voices = (async () => {
      for (;;) {
        const { value: data, done } = await areader.read();
        if (done) break;
        try {
          if (first !== null && !failed) {
            const rate = data.sampleRate;
            if (from === null) {
              from = data.timestamp;
              soundInfo = { sampleRate: rate, numberOfChannels: data.numberOfChannels };
              aenc.configure(aac(rate, data.numberOfChannels));
            }
            const gap = Math.round(((data.timestamp - from) / 1e6) * rate) - count;
            if (gap > rate / 20) {
              const quiet = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfChannels: data.numberOfChannels, numberOfFrames: gap, timestamp: data.timestamp, data: new Float32Array(gap * data.numberOfChannels) });
              aenc.encode(quiet);
              quiet.close();
              count += gap;
            }
            aenc.encode(data);
            count += data.numberOfFrames;
          }
        } catch (err) { fail(err); }
        data.close();
      }
    })();
  }

  return {
    async stop() {
      await Promise.all([vreader.cancel(), areader?.cancel()]);
      await Promise.all([pictures, voices]);
      try {
        // The board as it stood at the end, up to now.
        if (last && !failed) for (let n = Math.round((performance.now() - lastAt) * FPS / 1000); n > 0; n--) put(last);
        if (venc.state === 'configured') await venc.flush();
        if (aenc?.state === 'configured') await aenc.flush();
      } catch (err) { fail(err); }
      last?.close();
      if (venc.state !== 'closed') venc.close();
      if (aenc && aenc.state !== 'closed') aenc.close();
      if (failed) throw failed;
      if (!frames.length || !videoInfo) throw new Error('nothing was recorded');
      const tracks = [{ kind: 'video', timescale: FPS * 1000, delta: 1000, samples: frames, width, height, avcC: bytes(videoInfo.description), color: videoInfo.colorSpace }];
      if (sounds.length) {
        const { sampleRate, numberOfChannels, description } = soundInfo;
        tracks.push({ kind: 'audio', timescale: sampleRate, delta: 1024, samples: sounds, sampleRate, channels: numberOfChannels, asc: description ? bytes(description) : audioSpecificConfig(sampleRate, numberOfChannels) });
      }
      return [new Blob(mp4(tracks), { type: 'video/mp4' }), 'mp4'];
    },
  };
}

// ---- The MP4 file: ISO/IEC 14496-12, with the index (moov) before the samples (mdat), not fragmented.

const bytes = (b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n % 2 ** 32)];
const zeros = (n) => new Uint8Array(n);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const u32s = (list) => { const out = new Uint8Array(list.length * 4); const v = new DataView(out.buffer); list.forEach((n, i) => v.setUint32(i * 4, n)); return out; };
function cat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const box = (type, ...parts) => { const body = cat(parts); return cat([u32(body.length + 8), ascii(type), body]); };
const full = (type, version, flags, ...parts) => box(type, [version, ...u32(flags).slice(1)], ...parts);
const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

/** AAC-LC's AudioSpecificConfig, where the encoder does not give its own. */
function audioSpecificConfig(rate, channels) {
  const index = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(rate);
  return new Uint8Array([(2 << 3) | (index >> 1), ((index & 1) << 7) | (channels << 3)]);
}

/** The colour of the picture as the encoder says it is (H.273's numbers): BT.709, TV range, unless it says otherwise. */
function colr(color) {
  const primaries = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 }[color?.primaries] ?? 1;
  const transfer = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13, linear: 8 }[color?.transfer] ?? 1;
  const matrix = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 }[color?.matrix] ?? 1;
  return box('colr', ascii('nclx'), u16(primaries), u16(transfer), u16(matrix), [color?.fullRange ? 0x80 : 0]);
}

function sampleEntry(t) {
  if (t.kind === 'video') {
    return box('avc1', zeros(6), u16(1), zeros(16), u16(t.width), u16(t.height), u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), u16(0xffff),
      box('avcC', t.avcC), colr(t.color));
  }
  const esds = full('esds', 0, 0,
    [3, 23 + t.asc.length, 0, 1, 0], // the stream, number 1
    [4, 15 + t.asc.length, 0x40, 0x15, 0, 0, 0], u32(AUDIO_BPS), u32(AUDIO_BPS), // AAC, an audio stream
    [5, t.asc.length], t.asc,
    [6, 1, 2]);
  return box('mp4a', zeros(6), u16(1), zeros(8), u16(t.channels), u16(16), zeros(4), u32(t.sampleRate * 65536), esds);
}

/**
 * The file, as the parts of a Blob (the samples are not copied): `tracks` are
 * { kind, timescale, delta, samples: [{ data, key }], ... }, each sample `delta` long. The samples
 * of the tracks are laid out in turn, half a second of each at a time, as players read them.
 */
function mp4(tracks) {
  const MOVIE = 1000; // the movie's time scale: milliseconds
  // The chunks: runs of one track's samples, in the order of the file.
  const order = [];
  const at = tracks.map(() => 0);
  for (let time = 0.5; at.some((n, i) => n < tracks[i].samples.length); time += 0.5) {
    tracks.forEach((t, i) => {
      const to = Math.min(t.samples.length, Math.ceil((time * t.timescale) / t.delta));
      if (to > at[i]) { order.push({ track: i, from: at[i], to }); at[i] = to; }
    });
  }
  const total = tracks.reduce((n, t) => n + t.samples.reduce((m, s) => m + s.data.length, 0), 0);
  const big = total > 0xf0000000; // offsets past 4 GB take 64 bits
  const seconds = (t) => (t.samples.length * t.delta) / t.timescale;
  const length = Math.max(...tracks.map(seconds));

  const moov = (base) => {
    // Where each chunk starts in the file.
    let offset = base;
    const starts = tracks.map(() => []), counts = tracks.map(() => []);
    for (const c of order) {
      starts[c.track].push(offset);
      counts[c.track].push(c.to - c.from);
      for (let k = c.from; k < c.to; k++) offset += tracks[c.track].samples[k].data.length;
    }
    const trak = (t, i) => {
      const video = t.kind === 'video';
      const runs = []; // stsc: the chunks from this one on have this many samples
      counts[i].forEach((n, c) => { if (n !== counts[i][c - 1]) runs.push(c + 1, n, 1); });
      const keys = [];
      if (video) t.samples.forEach((s, k) => { if (s.key) keys.push(k + 1); });
      const stbl = box('stbl',
        full('stsd', 0, 0, u32(1), sampleEntry(t)),
        full('stts', 0, 0, u32(1), u32(t.samples.length), u32(t.delta)),
        ...(video ? [full('stss', 0, 0, u32(keys.length), u32s(keys))] : []),
        full('stsc', 0, 0, u32(runs.length / 3), u32s(runs)),
        full('stsz', 0, 0, u32(0), u32(t.samples.length), u32s(t.samples.map((s) => s.data.length))),
        big ? full('co64', 0, 0, u32(starts[i].length), cat(starts[i].map(u64))) : full('stco', 0, 0, u32(starts[i].length), u32s(starts[i])));
      return box('trak',
        full('tkhd', 0, 3, u32(0), u32(0), u32(i + 1), u32(0), u32(Math.round(seconds(t) * MOVIE)), zeros(8), u16(0), u16(0), u16(video ? 0 : 0x100), u16(0), MATRIX,
          u32((t.width || 0) * 65536), u32((t.height || 0) * 65536)),
        box('mdia',
          full('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(t.samples.length * t.delta), u16(0x55c4), u16(0)),
          full('hdlr', 0, 0, u32(0), ascii(video ? 'vide' : 'soun'), zeros(12), ascii(video ? 'Video\0' : 'Sound\0')),
          box('minf',
            video ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4)),
            box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
            stbl)));
    };
    return box('moov',
      full('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE), u32(Math.round(length * MOVIE)), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(tracks.length + 1)),
      ...tracks.map(trak));
  };

  const ftyp = box('ftyp', ascii('mp42'), u32(0), ascii('mp42'), ascii('isom'), ascii('avc1'));
  const head = big ? cat([u32(1), ascii('mdat'), u64(total + 16)]) : cat([u32(total + 8), ascii('mdat')]);
  const index = moov(ftyp.length + moov(0).length + head.length);
  const parts = [ftyp, index, head];
  for (const c of order) for (let k = c.from; k < c.to; k++) parts.push(tracks[c.track].samples[k].data);
  return parts;
}
