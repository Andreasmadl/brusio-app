import crypto from 'node:crypto';

export const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url');

export const sha256 = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

/** Codice leggibile tipo K7QF-M2XA (niente 0/O/1/I per non confondersi). */
export function readableCode(groups = 2, len = 4): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) {
    let p = '';
    for (let i = 0; i < len; i++) p += alphabet[crypto.randomInt(alphabet.length)];
    parts.push(p);
  }
  return parts.join('-');
}

export const normalizeCode = (c: string) => c.toUpperCase().replace(/[^0-9A-Z]/g, '');
