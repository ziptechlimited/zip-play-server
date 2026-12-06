import { loadConfig } from './config';
import { createApp } from './app';
import { memoryUsers, mongoUsers } from './auth';
import { memoryFeedback, mongoFeedback } from './feedback';
import { checkCloudinaryUrl } from './photos';
import { memoryStats, mongoStats } from './stats';
import { memoryStore, mongoStore } from './store';

const config = loadConfig();
const store = config.mongoUri ? await mongoStore(config.mongoUri) : memoryStore;
const app = await createApp(config, {
  rooms: store,
  stats: config.mongoUri ? mongoStats() : memoryStats(),
  users: config.mongoUri ? mongoUsers() : memoryUsers(),
  feedback: config.mongoUri ? mongoFeedback() : memoryFeedback(),
});
const cloudinaryProblem = checkCloudinaryUrl(process.env.CLOUDINARY_URL).problem;
console.log(`photos: ${config.cloudinary ? 'on' : `off (${cloudinaryProblem ?? 'set CLOUDINARY_URL'})`}, Google sign-in: ${config.googleClientIds.length ? 'on' : 'off (set GOOGLE_CLIENT_IDS)'}`);
if (!process.env.JWT_SECRET) console.warn('JWT_SECRET not set: using a temporary secret (sign-ins reset on restart).');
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
