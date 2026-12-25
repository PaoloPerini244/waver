import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export type Bucket = 'public' | 'private';

/** Dónde viven los bytes de los archivos (Neon Object Storage en la nube; en memoria en los tests). */
export interface FileStorage {
  /** URL prefirmada de 10 minutos para subir una sola clave, con tipo y tamaño fijados. */
  presignPut(
    bucket: Bucket,
    key: string,
    contentType: string,
    sizeBytes: number,
  ): Promise<{ url: string; headers: Record<string, string> }>;
  /** URL firmada de 5 minutos para ver un archivo del bucket privado. */
  presignGet(
    key: string,
    options: { contentType: string; disposition: 'inline' | 'attachment' },
  ): Promise<string>;
  get(bucket: Bucket, key: string): Promise<Buffer | null>;
  put(bucket: Bucket, key: string, body: Buffer, contentType: string): Promise<void>;
  delete(bucket: Bucket, key: string): Promise<void>;
  /** URL pública de un archivo del bucket público. */
  publicUrl(key: string): string;
}

const UPLOAD_URL_TTL_S = 10 * 60;
const VIEW_URL_TTL_S = 5 * 60;

export interface S3Config {
  S3_ENDPOINT: string;
  S3_REGION: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  S3_BUCKET_PUBLIC: string;
  S3_BUCKET_PRIVATE: string;
  S3_PUBLIC_BASE_URL: string;
}

/** Cualquier almacenamiento compatible con S3 (Neon Object Storage, D48). */
export function createS3Storage(config: S3Config): FileStorage {
  const client = new S3Client({
    region: config.S3_REGION,
    endpoint: config.S3_ENDPOINT,
    credentials: {
      accessKeyId: config.S3_ACCESS_KEY_ID,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY,
    },
    // Neon solo acepta rutas `endpoint/bucket/clave`.
    forcePathStyle: true,
    // Sin esto, el SDK firma en la URL de subida un checksum del cuerpo vacío y rechaza el
    // archivo real que sube el navegador.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const name = (bucket: Bucket) =>
    bucket === 'public' ? config.S3_BUCKET_PUBLIC : config.S3_BUCKET_PRIVATE;

  return {
    async presignPut(bucket, key, contentType, sizeBytes) {
      const command = new PutObjectCommand({
        Bucket: name(bucket),
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
      });
      const url = await getSignedUrl(client, command, {
        expiresIn: UPLOAD_URL_TTL_S,
        signableHeaders: new Set(['content-type', 'content-length']),
      });
      return { url, headers: { 'Content-Type': contentType } };
    },
    presignGet(key, { contentType, disposition }) {
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: config.S3_BUCKET_PRIVATE,
          Key: key,
          ResponseContentType: contentType,
          ResponseContentDisposition: disposition,
          ResponseCacheControl: 'private, no-store',
        }),
        { expiresIn: VIEW_URL_TTL_S },
      );
    },
    async get(bucket, key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: name(bucket), Key: key }));
        return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
      } catch (err) {
        if ((err as { name?: string }).name === 'NoSuchKey') return null;
        throw err;
      }
    },
    async put(bucket, key, body, contentType) {
      await client.send(
        new PutObjectCommand({
          Bucket: name(bucket),
          Key: key,
          Body: body,
          ContentType: contentType,
          ContentDisposition: 'inline',
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );
    },
    async delete(bucket, key) {
      await client.send(new DeleteObjectCommand({ Bucket: name(bucket), Key: key }));
    },
    publicUrl: (key) => `${config.S3_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}`,
  };
}

/** Para los tests: guarda los bytes en un Map. */
export function createMemoryStorage(baseUrl = 'https://files.test'): FileStorage & {
  objects: Map<string, Buffer>;
} {
  const objects = new Map<string, Buffer>();
  const id = (bucket: Bucket, key: string) => `${bucket}/${key}`;
  return {
    objects,
    presignPut: (bucket, key, contentType) =>
      Promise.resolve({
        url: `${baseUrl}/upload/${id(bucket, key)}`,
        headers: { 'Content-Type': contentType },
      }),
    presignGet: (key, { disposition }) =>
      Promise.resolve(`${baseUrl}/view/${id('private', key)}?disposition=${disposition}`),
    get: (bucket, key) => Promise.resolve(objects.get(id(bucket, key)) ?? null),
    put: (bucket, key, body) => {
      objects.set(id(bucket, key), body);
      return Promise.resolve();
    },
    delete: (bucket, key) => {
      objects.delete(id(bucket, key));
      return Promise.resolve();
    },
    publicUrl: (key) => `${baseUrl}/${key}`,
  };
}
