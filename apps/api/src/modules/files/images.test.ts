import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { normalizePhoto, sniffImageType } from './images.ts';

const image = (format: 'png' | 'jpeg' | 'webp') =>
  sharp({ create: { width: 4, height: 4, channels: 3, background: '#1677ff' } })
    [format]()
    .toBuffer();

describe('sniffImageType', () => {
  it('reconoce JPG, PNG y WEBP por su firma', async () => {
    expect(sniffImageType(await image('jpeg'))).toBe('image/jpeg');
    expect(sniffImageType(await image('png'))).toBe('image/png');
    expect(sniffImageType(await image('webp'))).toBe('image/webp');
  });

  it('rechaza lo que no es imagen aunque diga serlo', () => {
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(Buffer.from('%PDF-1.7'))).toBeNull();
  });
});

describe('normalizePhoto', () => {
  it('devuelve un WEBP sin metadatos', async () => {
    const withExif = await sharp(await image('jpeg'))
      .withMetadata({ exif: { IFD0: { Copyright: 'secreto' } } })
      .jpeg()
      .toBuffer();
    const out = await normalizePhoto(withExif);
    expect(sniffImageType(out)).toBe('image/webp');
    expect((await sharp(out).metadata()).exif).toBeUndefined();
  });
});
