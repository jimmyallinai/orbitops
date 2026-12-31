import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type OrbitConfig } from './config.js';
import { OrbitDatabase } from './db/database.js';
import { DurableRuntime } from './domain/runtime.js';
import { registerSandboxPortal } from './api/sandbox-portal.js';
import { registerApiRoutes } from './api/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface OrbitServerInstance {
  app: ReturnType<typeof Fastify>;
  db: OrbitDatabase;
  runtime: DurableRuntime;
  resetFlaky: () => void;
  setBaseUrl: (url: string) => void;
  close: () => Promise<void>;
}

export async function createOrbitServer(overrides?: Partial<OrbitConfig>): Promise<OrbitServerInstance> {
  const config: OrbitConfig = { ...loadConfig(), ...overrides };
  const db = new OrbitDatabase(config.DATABASE_PATH);
  let baseUrl = `http://${config.HOST}:${config.PORT}`;

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

  const { resetFlaky } = registerSandboxPortal(app, db);
  const runtime = new DurableRuntime(db, config, () => baseUrl);
  registerApiRoutes(app, { db, config, runtime });

  const webDist = path.resolve(__dirname, '../dist/web');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/sandbox-portal/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  return {
    app,
    db,
    runtime,
    resetFlaky,
    setBaseUrl(url: string) {
      baseUrl = url;
    },
    async close() {
      await app.close();
      db.close();
    }
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const config = loadConfig();
  const instance = await createOrbitServer(config);
  const addr = await instance.app.listen({ host: config.HOST, port: config.PORT });
  instance.setBaseUrl(addr);

  console.log(`\n🛰️  OrbitOps Durable Browser Runtime running at ${addr}`);
  console.log(`🧪 Built-in Target Portals: ${addr}/sandbox-portal/pricing | /flaky | /poisoned`);
  console.log(`🛡️  External Sink Kill Switch: ${config.EXTERNAL_SINK_ENABLED ? 'LIVE' : 'SAFE SANDBOX (/sandbox-portal/sink)'}\n`);

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
