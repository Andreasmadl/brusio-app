import path from 'node:path';

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variabile d'ambiente mancante: ${name}`);
  return v;
}

const dataDir = process.env.DATA_DIR ?? path.resolve('data');

export const config = {
  port: Number(process.env.PORT ?? 3100),
  host: process.env.HOST ?? '0.0.0.0',
  dataDir,
  dbPath: path.join(dataDir, 'brusio.db'),
  soundsDir: path.join(dataDir, 'sounds'),
  updatesDir: path.join(dataDir, 'updates'),
  avatarsDir: path.join(dataDir, 'avatars'),
  /** token con cui GitHub Actions pubblica le versioni dell'app Windows (vuoto = pubblicazione spenta) */
  desktopUploadToken: process.env.DESKTOP_UPLOAD_TOKEN ?? '',
  migrationsDir: process.env.MIGRATIONS_DIR ?? path.resolve('migrations'),
  /** cartella con la build della webapp (vuota in sviluppo: ci pensa Vite) */
  webDir: process.env.WEB_DIR,
  /** origine pubblica, es. https://brusio.andreasmadl.com */
  publicOrigin: process.env.PUBLIC_ORIGIN ?? 'http://localhost:5173',
  /** URL con cui il SERVER parla a LiveKit (API Twirp) */
  livekitApiUrl: process.env.LIVEKIT_API_URL ?? 'http://127.0.0.1:7880',
  /** URL wss che diamo ai client */
  livekitPublicUrl: process.env.LIVEKIT_PUBLIC_URL ?? 'ws://localhost:7880',
  livekitKey: req('LIVEKIT_API_KEY'),
  livekitSecret: req('LIVEKIT_API_SECRET'),
  cookieSecure: (process.env.COOKIE_SECURE ?? 'true') !== 'false',
  /** IP del reverse proxy di cui fidarsi per X-Forwarded-For */
  trustProxy: process.env.TRUST_PROXY ?? '127.0.0.1',
  sessionDays: 90,
} as const;
