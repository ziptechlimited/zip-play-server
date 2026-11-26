import { loadConfig } from './config';
import { createApp } from './app';
import { memoryStore, mongoStore } from './store';

const config = loadConfig();
const store = config.mongoUri ? await mongoStore(config.mongoUri) : memoryStore;
const app = await createApp(config, store);
const port = await app.listen(config.port);
console.log(
  `ZipPlay server on :${port} (${config.mongoUri ? `MongoDB, ${app.rooms.rooms.size} rooms restored` : 'memory only'}), ` +
    `web: ${config.publicWebUrl}, allowed origins: ${config.corsOrigins.join(', ')}`,
);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    process.exit(0);
  });
}
