# Deploying ZipPlay

ZipPlay is deployed as three parts:

| Part | Host | Address (free tier) |
|---|---|---|
| Room server (this repo) | Render | `https://zipplay-server.onrender.com` |
| Database for rooms | MongoDB Atlas | connection string, kept secret |
| Website (`client` repo) | Vercel | `https://zipplay.vercel.app` |
| Mobile app (`mobile` repo) | App Store / Play Store builds | reads the two addresses above |

The addresses are examples. Render and Vercel pick the final names when you create the projects. Write yours down as you go, because steps 3–5 need them.

**Order matters:** database → server → website → tell the server the website's address → mobile builds.

---

## 0. Before you start

1. Push each project to its own GitHub repo: `server`, `client` and `mobile`.
   - Run `npm run sync:check` in `server/` first, so the copies you push match.
2. Create accounts on [MongoDB Atlas](https://www.mongodb.com/atlas), [Render](https://render.com) and [Vercel](https://vercel.com). Signing in with GitHub is easiest.

## 1. Database: MongoDB Atlas (about 5 minutes)

1. **Create a cluster.** Choose the free **M0** tier, in a region close to your players (and to your Render region).
2. **Add a database user.** Go to **Security → Database Access → Add user**. Choose a username and a long password. Avoid `@ : / ? # %` in the password, or URL-encode them.
3. **Allow connections.** Go to **Security → Network Access → Add IP address → Allow access from anywhere** (`0.0.0.0/0`).
   - This is needed because Render's free and Starter plans have no fixed outgoing IP. The database is still protected by the username and password.
4. **Copy the connection string.** Go to **Database → Connect → Drivers** and copy the string, then add the database name `zipplay` before the `?`:
   ```
   mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/zipplay?retryWrites=true&w=majority
   ```

ZipPlay stores one small document per room. Rooms expire on their own after 24 hours idle, so the free 512 MB tier is far more than enough.

## 2. Server: Render (about 5 minutes)

1. In Render, go to **New → Blueprint** and connect the **server** repo. Render reads `render.yaml`, which sets the build, start, health check, a single instance and `NODE_ENV=production`.
2. Render asks for three values:

   | Key | Value for now |
   |---|---|
   | `MONGODB_URI` | the Atlas connection string from step 1 |
   | `CORS_ORIGINS` | `https://zipplay.vercel.app` (your expected Vercel address; you'll confirm it in step 4) |
   | `PUBLIC_WEB_URL` | the same Vercel address |

3. Click **Apply**. The first build takes a few minutes.
4. Check that it's up: open `https://<your-render-name>.onrender.com/health`. It should show `{"ok":true,"rooms":0}`. The **Logs** tab should show a line like this:
   ```
   ZipPlay server on :10000 (MongoDB, 0 rooms restored), ... allowed origins: https://zipplay.vercel.app
   ```
   If the log says `CORS_ORIGINS must be set in production`, the value from step 2 is missing.

**Free plan or paid?** On the **Free** plan, the server sleeps after 15 minutes without traffic, and the first visitor then waits up to a minute while it wakes. The apps start waking it as soon as they open, and rooms are restored from MongoDB, so nothing is lost. For real events, use **Starter** (paid, always on). You can change this under **Settings → Instance Type** at any time.

Keep **one instance**. Rooms live in the server's memory, so a second instance wouldn't see the first one's rooms.

## 3. Website: Vercel (about 3 minutes)

1. In Vercel, go to **Add New → Project** and import the **client** repo. It detects Vite, and `vercel.json` sets the build and page routing.
2. Under **Environment Variables**, add:

   | Key | Value |
   |---|---|
   | `VITE_SERVER_URL` | `https://<your-render-name>.onrender.com` (no trailing slash) |

   The build refuses to run without it, so a misconfigured site can't go live by accident.
3. Click **Deploy**, then note the address Vercel gives you, for example `https://zipplay.vercel.app`.

**Plan note:** Vercel's free **Hobby** plan is for non-commercial use. If ZipPlay is a commercial ZipTech product, Vercel's terms require the **Pro** plan. ZipTech Labs is in the same position.

## 4. Point the server at the website

On Render, go to **zipplay-server → Environment** and set:

| Key | Value |
|---|---|
| `CORS_ORIGINS` | `https://<your-vercel-address>,https://<vercel-project>-*.vercel.app` |
| `PUBLIC_WEB_URL` | `https://<your-vercel-address>` |

- The `*` entry lets Vercel's preview deployments (each branch or PR gets its own address) reach the server too. Remove it if you don't want previews to have access.
- Use exact addresses with no trailing slash.

Choose **Save, rebuild, and deploy**.

## 5. Check it end to end

1. Open the website on a laptop. Pick a group, choose **Imposter**, and create a room.
2. On a phone using **mobile data** (so it's genuinely remote), scan the QR or open the site and join with the code.
3. Add a third player (another tab or phone) and play a round.
4. On Render, click **Manual Deploy → Deploy latest commit** while the room is open. Once it's back, the players reconnect into the same room with the same scores.

## 6. Mobile builds

1. Put the real addresses in `mobile/config/production.json`:
   ```json
   { "SERVER_URL": "https://<your-render-name>.onrender.com", "WEB_URL": "https://<your-vercel-address>" }
   ```
   `flutter test` checks that both are `https` and filled in.
2. Build:
   ```bash
   flutter build ipa       --dart-define-from-file=config/production.json   # iOS (needs Apple Developer account + signing)
   flutter build appbundle --dart-define-from-file=config/production.json   # Android (needs an upload key)
   ```
   - Local runs use `--dart-define-from-file=config/local.json`.
   - Code signing and store listings are separate steps on your Apple and Google developer accounts.

QR codes and invite links in the app point at `WEB_URL`. Local Play doesn't use the server at all.

---

## Updating

- **Website or server change:** push to the repo's main branch, and Vercel and Render deploy automatically.
- **Shared code change** (game rules, decks):
  1. Edit it in `server/`.
  2. Run `npm run content`, `npm run fixtures` (if behaviour changed) and `npm test`.
  3. Run `npm run sync`, then commit and push all three repos.
  4. Deploy the server first; old website tabs keep working.
- **Changes old apps can't handle:** bump `PROTOCOL_VERSION`, and later `MIN_PROTOCOL`, in `src/shared/engine/room/protocol.ts`. Phones in the wild update slowly, so prefer changes that only add things.

## Troubleshooting

| Symptom | Check |
|---|---|
| Website says it can't reach the server | `VITE_SERVER_URL` on Vercel (then redeploy the site), `CORS_ORIGINS` on Render matches the address in the browser exactly, and the server may still be waking (free plan) |
| Render build fails: `esbuild: not found` | The build command must be `npm ci --include=dev && npm run build` (as in `render.yaml`) |
| Logs show `MongoServerError: bad auth` | Username or password in `MONGODB_URI`; URL-encode special characters |
| Logs show MongoDB timeouts | Atlas **Network Access** must allow `0.0.0.0/0` |
| Rooms disappear after a deploy | `MONGODB_URI` isn't set; the startup log says `memory only` |
| App can't join online rooms but the website can | The app was built without `config/production.json`, so it's still pointing at `localhost` |
