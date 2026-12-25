import sharp from 'sharp';

type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

/** Tipo real de la imagen por su firma (los primeros bytes), sin creerle a la extensión. */
export function sniffImageType(bytes: Buffer): ImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Foto de perfil: se re-codifica a WEBP de 512×512 como máximo. sharp no copia los
 * metadatos (EXIF, GPS) salvo que se le pida, y `rotate()` aplica la orientación antes.
 */
export function normalizePhoto(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(512, 512, { fit: 'cover' })
    .webp({ quality: 82 })
    .toBuffer();
}

/** ¿Es un PDF? Por la firma `%PDF-` al principio. */
export function isPdf(bytes: Buffer): boolean {
  return bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '%PDF-';
}

/**
 * Comprobante en imagen: se re-codifica a WEBP (sin EXIF ni GPS) con 2000 px de lado
 * como máximo, sin agrandarla, para que se siga leyendo el texto.
 */
export function normalizeReceiptImage(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(2000, 2000, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85 })
    .toBuffer();
}
