// Prepara la foto profilo nel browser: ritaglio quadrato centrale, 512×512, PNG.
// Il browser legge anche HEIC (Safari) e rispetta l'orientamento EXIF; il canvas toglie i metadati.
const OUT = 512;

export async function squareImage(file: File): Promise<Blob> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // ripiego: tramite <img> (alcuni formati passano solo da qui)
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      bmp = await createImageBitmap(img);
    } catch {
      // il browser non la sa leggere: la mando com'è e ci prova il server
      return file;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const side = Math.min(bmp.width, bmp.height);
  const size = Math.min(OUT, side);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
  bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('canvas'))), 'image/png'));
}
