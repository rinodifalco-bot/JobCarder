import path from 'node:path';

export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  dataDir: string;
  webDir: string | null;
  publicUrl: string;
  /** For looking up addresses. Optional. */
  googleMapsKey?: string;
  /** For reading photos of supplier invoices. Optional. */
  anthropicKey?: string;
}

export function loadConfig(env = process.env): Config {
  const jwtSecret = env.JWT_SECRET ?? '';
  if (env.NODE_ENV === 'production' && jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters in production');
  }
  return {
    port: Number(env.PORT ?? 8080),
    databaseUrl: env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/jobcarder',
    jwtSecret: jwtSecret || 'dev-only-secret-change-me-dev-only-secret',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    webDir: env.WEB_DIR ? path.resolve(env.WEB_DIR) : null,
    publicUrl: env.PUBLIC_URL ?? 'http://localhost:8080',
    googleMapsKey: env.GOOGLE_MAPS_API_KEY?.trim() || undefined,
    anthropicKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
  };
}
