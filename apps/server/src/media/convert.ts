// Conversione dei suoni caricati: ffprobe per controllare, ffmpeg per normalizzare.
// Uscita: mono 48 kHz, silenzio iniziale tolto, loudnorm a 2 passate (I=-16 LUFS, TP=-1.5), Opus/Ogg 64 kbit/s.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export class MediaError extends Error {
  constructor(public code: string, msg?: string) {
    super(msg ?? code);
  }
}

interface Probe {
  durationMs: number;
  hasAudio: boolean;
}

async function probe(file: string): Promise<Probe> {
  try {
    const { stdout } = await run(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file],
      { timeout: 15_000, maxBuffer: 1 << 20 },
    );
    const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
    return {
      durationMs: Math.round(Number(j.format?.duration ?? 0) * 1000),
      hasAudio: !!j.streams?.some((s) => s.codec_type === 'audio'),
    };
  } catch {
    throw new MediaError('file_non_audio', 'Il file non sembra un audio valido');
  }
}

const TRIM = 'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.02';
const TARGET = 'I=-16:TP=-1.5:LRA=11';

export interface Converted {
  buffer: Buffer;
  hash: string;
  durationMs: number;
}

/** Converte il file caricato; rifiuta se, tolto il silenzio iniziale, supera maxMs. */
export async function convertSound(input: Buffer, maxMs: number): Promise<Converted> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brusio-'));
  const src = path.join(dir, 'in');
  const out = path.join(dir, 'out.ogg');
  try {
    await fs.writeFile(src, input);
    const p = await probe(src);
    if (!p.hasAudio) throw new MediaError('file_non_audio', 'Il file non contiene audio');
    // margine: il silenzio iniziale viene tolto, il controllo vero è sul risultato
    if (p.durationMs > maxMs + 5_000) throw new MediaError('troppo_lungo', `Massimo ${maxMs / 1000} secondi`);

    // passata 1: misura
    const { stderr } = await run(
      'ffmpeg',
      ['-hide_banner', '-nostats', '-i', src, '-vn', '-af', `${TRIM},loudnorm=${TARGET}:print_format=json`, '-f', 'null', '-'],
      { timeout: 30_000, maxBuffer: 4 << 20 },
    );
    const m = /\{[^{}]*"input_i"[^{}]*\}/s.exec(stderr);
    if (!m) throw new MediaError('conversione', 'Misura del volume non riuscita');
    const meas = JSON.parse(m[0]) as Record<string, string>;
    const lin =
      `loudnorm=${TARGET}:measured_I=${meas.input_i}:measured_TP=${meas.input_tp}:measured_LRA=${meas.input_lra}` +
      `:measured_thresh=${meas.input_thresh}:offset=${meas.target_offset}:linear=true`;

    // passata 2: applica e codifica
    await run(
      'ffmpeg',
      [
        '-hide_banner', '-nostats', '-y', '-i', src, '-vn', '-map_metadata', '-1',
        '-af', `${TRIM},${lin},aresample=48000,alimiter=limit=0.8:level=false`,
        '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-application', 'audio',
        out,
      ],
      { timeout: 30_000, maxBuffer: 4 << 20 },
    );
    const res = await probe(out);
    if (res.durationMs < 50) throw new MediaError('vuoto', 'Il suono è vuoto o solo silenzio');
    if (res.durationMs > maxMs + 60)
      throw new MediaError('troppo_lungo', `Dura ${(res.durationMs / 1000).toFixed(1)} s: massimo ${maxMs / 1000} s`);
    const buffer = await fs.readFile(out);
    return { buffer, hash: crypto.createHash('sha256').update(buffer).digest('hex'), durationMs: res.durationMs };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
