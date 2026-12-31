import { z } from 'zod';

const boolFromEnv = (def: boolean) =>
  z.preprocess((v) => {
    if (v === undefined || v === '') return def;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.toLowerCase() === 'true' || v === '1';
    return def;
  }, z.boolean());

const numFromEnv = (def: number) =>
  z.preprocess((v) => {
    if (v === undefined || v === '') return def;
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
  }, z.number());

const EnvSchema = z.object({
  PORT: numFromEnv(3002),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_PATH: z.string().default('./data/orbitops.db'),
  BROWSER_ENGINE: z.enum(['auto', 'playwright', 'http']).default('auto'),
  CHROMIUM_EXECUTABLE_PATH: z.string().default(''),
  EXTERNAL_SINK_ENABLED: boolFromEnv(false),
  EXTERNAL_SINK_TIMEOUT_MS: numFromEnv(5000),
  DEFAULT_SINK_URL: z.string().default('')
});

export type OrbitConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OrbitConfig {
  return EnvSchema.parse(env);
}
