// Foto profilo: qualsiasi immagine → quadrata (ritaglio centrale) 256×256 WebP, senza metadati.
// Il browser la ritaglia e riduce già (così funzionano anche le HEIC dell'iPhone); qui si ricodifica comunque
// per non salvare mai i byte originali del client.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MediaError } from './convert.js';

const run = promisify(execFile);
export const AVATAR_SIZE = 256;

export async function convertAvatar(input: Buffer): Promise<{ hash: string; data: Buffer }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'avatar-'));
  try {
    const src = path.join(dir, 'in');
    const out = path.join(dir, 'out.webp');
    await fs.writeFile(src, input);
    const S = AVATAR_SIZE;
    await run(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', src,
        '-frames:v', '1',
        '-vf', `scale=${S}:${S}:force_original_aspect_ratio=increase:flags=lanczos,crop=${S}:${S},format=rgba`,
        '-map_metadata', '-1',
        '-c:v', 'libwebp', '-quality', '85', '-compression_level', '6',
        out,
      ],
      { timeout: 20_000 },
    ).catch(() => {
      throw new MediaError('immagine_non_valida', 'Questa immagine non si riesce a leggere: prova con JPG o PNG.');
    });
    const data = await fs.readFile(out);
    if (!data.length) throw new MediaError('immagine_non_valida');
    return { hash: crypto.createHash('sha256').update(data).digest('hex'), data };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
