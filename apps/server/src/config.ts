import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name} (see .env.example)`);
  return value;
}

/** `DEFAULT_STORAGE_QUOTA_GB` in bytes (GB of 1024³ bytes), or null for unlimited. */
function defaultStorageQuota(): number | null {
  const value = process.env.DEFAULT_STORAGE_QUOTA_GB;
  if (!value) return null;
  const gb = Number(value);
  if (!(gb >= 0)) throw new Error(`DEFAULT_STORAGE_QUOTA_GB must be a number of GB, not ${value}`);
  return Math.round(gb * 1024 ** 3);
}

/** S3-compatible object storage, when `S3_BUCKET` is set; local disk otherwise. */
function s3Config() {
  const bucket = process.env.S3_BUCKET;
  if (!bucket) return null;
  return {
    bucket,
    endpoint: process.env.S3_ENDPOINT || undefined,
    region: process.env.S3_REGION || 'us-east-1',
    accessKeyId: required('S3_ACCESS_KEY_ID'),
    secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
    /** `bucket` in the path rather than the host name (some servers only do this). */
    pathStyle: process.env.S3_PATH_STYLE === 'true',
  };
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '127.0.0.1',
  /** Read when first used (the pool's first query), so modules importing `db.ts` load without it. */
  get databaseUrl(): string {
    return required('DATABASE_URL');
  },
  /** Files on local disk: originals, renders and LUTs without S3, and uploads in progress. */
  storageDir: path.resolve(repoRoot, process.env.STORAGE_DIR ?? 'data'),
  s3: s3Config(),
  webDistDir: path.resolve(repoRoot, 'apps/web/dist'),
  /**
   * The model behind search by description (`scripts/fetch-embedding-models.sh`). Without
   * it, photos aren't embedded and searches match text only.
   */
  embeddingModelsDir: path.resolve(repoRoot, process.env.EMBEDDING_MODELS_DIR ?? 'models/embeddings'),
  /**
   * The depth model (`scripts/fetch-depth-models.sh`) behind masks' depth ranges (roadmap
   * 4.23). Without it, photos get no depth map and depth ranges select everything.
   */
  depthModelsDir: path.resolve(repoRoot, process.env.DEPTH_MODELS_DIR ?? 'models/depth'),
  /**
   * The sky model (`scripts/fetch-sky-models.sh`) behind masks' sky parts (roadmap 4.23).
   * Without it, photos get no sky map and sky parts select everything.
   */
  skyModelsDir: path.resolve(repoRoot, process.env.SKY_MODELS_DIR ?? 'models/sky'),
  /** Raw denoise models (`scripts/fetch-denoise-models.sh`), served as they are. */
  denoiseModelsDir: path.resolve(repoRoot, process.env.DENOISE_MODELS_DIR ?? 'models/denoise'),
  /** Sign-up without an invitation. */
  allowSignup: process.env.ALLOW_SIGNUP === 'true',
  /** Signed out, `/` shows the landing page (the project's front page); else the sign-in page. */
  landingPage: process.env.LANDING_PAGE === 'true',
  /** Quota of accounts created without an invitation. */
  defaultStorageQuota: defaultStorageQuota(),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  /**
   * Take the client's address from X-Forwarded-For (rate limits count by address when
   * signed out). Only behind a proxy that sets it, and that clients can't go around.
   */
  trustProxy: process.env.TRUST_PROXY === 'true',
  /**
   * The build running: the commit the image was built from (`RAWTISSERIE_REVISION`, set
   * by CI), else this start (in development, each restart counts as a new build). Renders
   * that failed are tried again by each new build (`render/queue.ts`).
   */
  revision: process.env.RAWTISSERIE_REVISION || `dev-${new Date().toISOString()}`,
  sessionTtlDays: 30,
  maxUploadBytes: 400 * 1024 * 1024,
  renderConcurrency: Math.max(1, Number(process.env.RENDER_CONCURRENCY ?? 2)),
  migrateOnStart: process.env.MIGRATE_ON_START !== 'false',
  /**
   * Let users connect instances at private or loopback addresses (to send them photos).
   * Off by default: the server makes those requests, which could reach what only it can.
   */
  allowPrivateInstances: process.env.ALLOW_PRIVATE_INSTANCES === 'true',
};
