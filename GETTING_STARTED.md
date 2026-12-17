# ClipSmith Beginner's Setup & Connectors Guide

New to ClipSmith? Welcome! This guide walks you through everything in plain English—from cloning the repo and tailoring it to your own computer, to connecting all 8 social media platforms and plugging in optional upgrades (stock B-roll, AI voice-overs, lip-sync, webhooks, watch folders, MCP for AI assistants, and team logins).

> **Good to know before you start:** ClipSmith runs **100% on your own computer**. Your source videos, transcripts, rendered clips, and database stay inside your local `data/` folder—nothing is sent to paid transcription APIs unless you explicitly choose to connect an external service.

---

## Quick Map: What Do I Actually Need?

| Goal | What you need | Time to set up |
|---|---|---|
| **Turn videos into clips locally** (no social posting) | Node 22.5+, FFmpeg, `uv` (Python tool), `yt-dlp` (optional, for URLs) | ~5–10 mins |
| **Make it faster with an NVIDIA GPU** | Run `npm run setup:cuda` (or let `npm run dev` do it automatically on Windows) | ~2 mins |
| **Smarter AI clip selection** | Hermes Agent CLI on your computer (optional—built-in heuristic scorer works without it) | ~3 mins |
| **Auto-post Shorts/Reels/Videos** | `.env` keys for each platform + Cloudflare R2/AWS S3 (only required for Instagram & Threads) | ~10–25 mins per app |
| **Optional extras** | Local B-roll overlays (CLIP embeddings), Piper/NVIDIA (voice-over), Wav2Lip (lip-sync), Webhooks, Watch Folder, MCP | Any time later |

---

## Part 1: Setting Up Your Personal Local Build

### 1.1 Install the basic building blocks

Before opening ClipSmith, install these free tools on your computer:

1. **Git** — to download the project.
2. **Node.js (version 22.5 or newer — Node 24 recommended)** — ClipSmith uses Node's built-in SQLite database (`node:sqlite`), so older Node versions won't work.
   - Check your version in a terminal: `node -v`
3. **FFmpeg and FFprobe** — the video/audio engine that cuts, crops, burns captions, and checks output quality.
   - Windows: install via winget (`winget install Gyan.FFmpeg`) or download a build and add its `bin/` folder to your system `PATH`.
   - macOS: `brew install ffmpeg`
   - Linux (Ubuntu/Debian): `sudo apt install ffmpeg`
   - Verify: `ffmpeg -version` and `ffprobe -version`
4. **`uv` (fast Python manager)** — ClipSmith uses `uv` to create its own isolated `.venv` Python environment automatically and install `faster-whisper` (speech-to-text), `numpy`, and `opencv-python-headless` (YuNet face tracking).
   - Windows PowerShell: `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`
   - macOS/Linux: `curl -LsSf https://astral.sh/uv/install.sh | sh`
5. **`yt-dlp` (optional, needed only if you paste YouTube/Twitch/VOD links)** — skip this if you only upload local `.mp4`/`.mkv`/`.mov` files from your hard drive.
   - Windows: `winget install yt-dlp.yt-dlp` (also recommended: install **Deno** if YouTube asks for a JS runtime, or update regularly via `yt-dlp -U`).
   - macOS/Linux: `brew install yt-dlp` or via `uv tool install yt-dlp`.
6. **Hermes Agent CLI (optional)** — gives you AI-powered hook writing and peak selection. Without it, ClipSmith automatically falls back to its built-in multimodal scorer (audio energy + scene changes + speech + YouTube heatmap) so you never get stuck.

---

### 1.2 Download, configure, and launch for the first time

Open a terminal inside the folder where you cloned the repository:

```bash
# 1. Install JavaScript dependencies
npm install

# 2. Create your personal .env settings file from the template
cp .env.example .env          # macOS / Linux / Git Bash
# copy .env.example .env      # Windows Command Prompt (cmd)
# Copy-Item .env.example .env # Windows PowerShell

# 3. Start ClipSmith!
npm run dev
```

**What happens on that very first `npm run dev`?**
- ClipSmith checks your computer for `ffmpeg`, `ffprobe`, `yt-dlp`, `python`, and `hermes`.
- It automatically creates a `.venv` Python 3.12 folder and installs `faster-whisper`, `numpy`, and `opencv-python-headless` from `requirements.txt`.
- On **Windows with an NVIDIA GPU**, it automatically installs the CUDA 12 libraries (`nvidia-cublas-cu12`, `nvidia-cudnn-cu12`) so transcription runs fast on your graphics card instead of your CPU. *(If you ever want to install them manually later, run `npm run setup:cuda`.)*
- It creates your local `data/` directory (`data/clipsmith.db` database, `data/jobs/`, `data/uploads/`).
- It starts the **Backend Server** on `http://127.0.0.1:3001` (or the next free port) and the **Web UI** at **`http://127.0.0.1:5173`**.

Open **`http://127.0.0.1:5173/setup`** in your browser right away. Every core tool (`FFmpeg`, `FFprobe`, `Python / faster-whisper`, GPU/CPU detection) should show green. If `Hermes CLI` shows fallback, that's fine—clipping still works!

> **Important:** Whenever you change any setting in `.env`, stop `npm run dev` (`Ctrl+C`) and start it again so ClipSmith picks up your edits.

---

### 1.3 Customize `.env` for YOUR computer's hardware

Think of `.env` as your personal control panel. Open `.env` in any text editor (VS Code, Notepad, TextEdit) and pick the profile that matches your PC:

#### Profile A: Modest Laptop / CPU-Only / Limited Disk Space
```env
WHISPER_MODEL=tiny              # Fast & light on CPU (options: tiny, base, small, medium)
CLIPSMITH_ENCODER=cpu           # Uses x264 CPU encoding
CLIPSMITH_RESOURCE_MODE=eco     # Keeps RAM/CPU usage gentle so your PC stays responsive
YTDLP_MAX_HEIGHT=480            # Downloads smaller VOD files (~6x smaller than 1080p!)
HERMES_MODE=fast                # Instant local scoring without calling an LLM CLI
```

#### Profile B: Gaming / Creator PC with NVIDIA RTX GPU (e.g. RTX 3050 / 3060 / 4070)
```env
WHISPER_MODEL=base              # Great speed/accuracy balance (or 'small' / 'medium' on >=8 GB VRAM)
CLIPSMITH_ENCODER=auto          # Auto-uses NVIDIA NVENC hardware encoding + scale_cuda
CLIPSMITH_RESOURCE_MODE=auto    # Automatically scales workers using live GPU/RAM headroom
WHISPER_MAX_VRAM_MB=0           # Optional ceiling (e.g. 4500 on 6 GB laptops to stay safely under VRAM limit)
INGEST_PARALLEL_WHISPER=1       # Overlaps audio transcription with remaining video checks on long VODs
YTDLP_MAX_HEIGHT=1080
```

#### Moving storage to a bigger secondary drive (SSD/HDD)
Videos take up space! If your `C:` drive is small, point ClipSmith at another drive in `.env`:
```env
CLIPSMITH_DATA_DIR=D:\ClipSmithData
CLIPSMITH_ARCHIVE_RETENTION_DAYS=14
CLIPSMITH_TEMP_RETENTION_HOURS=24
# CLIPSMITH_MAX_DATA_BYTES=107374182400   # Optional hard cap (e.g. 100 GiB)
```

#### Running as a permanent local app (Production Mode) instead of Dev Mode
Once you're happy with your settings and don't need Vite hot-reloading:
```bash
npm run build
npm start
```
Then open `http://127.0.0.1:3001` (or whatever `PORT` you set in `.env`). If you set a custom `CLIPSMITH_TOKEN=my-secret-passphrase` in `.env`, the server injects it automatically when serving `index.html`.

---

## Part 2: Connecting Your Social Media Accounts

Skip this entire section if you only want to download `.mp4` clips / `.zip` packs manually!

### Step 0: Understand the 3 Ground Rules

1. **Turn on the publishing scheduler** in `.env`:
   ```env
   CLIPSMITH_SOCIAL_ENABLED=1
   ```
2. **Understand the Privacy Safety Lock** (on by default!):
   ```env
   CLIPSMITH_SOCIAL_PRIVACY_LOCK=1
   ```
   While this is `1`, **every upload is forced to Private / Unlisted / Draft (`SELF_ONLY` / `UNPUBLISHED`)** even if you select "Public" in the UI. Test everything privately first! Only change it to `CLIPSMITH_SOCIAL_PRIVACY_LOCK=0` once you've verified a test clip looks great on your channel.
3. **Keep `PORT=3001` (and match your origins):**
   Every social platform asks for an **Authorized Redirect URI / Callback URL** during app setup. By default in dev, that URL starts with:
   `http://127.0.0.1:3001/api/social/accounts/<platform>/callback`
   *(Tip: Go to `/social` in ClipSmith and open **OAuth & .env Setup Checklist**—it has one-click **Copy** buttons for every callback URL!)*
   If your `3001` port is free, `npm run dev` binds right to `3001`. Make sure `CLIPSMITH_PUBLIC_ORIGIN=http://127.0.0.1:5173` and `CLIPSMITH_API_ORIGIN=http://127.0.0.1:3001` match where you open the UI and API.

> **Where are my passwords/tokens stored?** Encrypted on disk using AES-256-GCM inside SQLite. The encryption key lives **outside** `data/` at `%LOCALAPPDATA%\ClipSmith\social-vault.key` on Windows (or inside your config dir, or override with `CLIPSMITH_SOCIAL_KEY` in `.env`). **Back up this key file** alongside backups!

---

### Optional (Required ONLY for Instagram Reels & Meta Threads): Public Cloud Staging (Cloudflare R2 or AWS S3)

**Why is this needed?**
YouTube, TikTok, LinkedIn, Bluesky, Facebook, and X let ClipSmith send your `.mp4` file directly from your hard drive. **Instagram Reels and Meta Threads cannot read files off your private laptop**—Meta's servers require a public `https://` URL to pull the video from.

ClipSmith solves this automatically: when queuing an Instagram/Threads post, it temporarily uploads the clip to your S3/R2 bucket, hands Meta the temporary HTTPS URL, and automatically cleans it up once published (default TTL cleanup: `CLIPSMITH_SOCIAL_S3_TTL_HOURS=12`).

**How to set up Cloudflare R2 (has a generous free tier, zero egress fees):**
1. Sign up for Cloudflare -> go to **R2 Object Storage** -> **Create bucket** (e.g., `clipsmith-staging`).
2. Under the bucket's **Settings -> Public Access**, enable **R2.dev subdomain** (or attach a custom domain) and copy that public base URL (e.g. `https://pub-xxxx.r2.dev`).
3. Go to **R2 Overview -> Manage R2 API Tokens -> Create API Token** with **Object Read & Write** permissions for that bucket. Copy the S3 Endpoint URL, Access Key ID, and Secret Access Key.
4. Add these 6 lines to `.env`:
   ```env
   CLIPSMITH_S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   CLIPSMITH_S3_REGION=auto
   CLIPSMITH_S3_BUCKET=clipsmith-staging
   CLIPSMITH_S3_ACCESS_KEY_ID=your_access_key_id
   CLIPSMITH_S3_SECRET_ACCESS_KEY=your_secret_access_key
   CLIPSMITH_S3_PUBLIC_BASE_URL=https://pub-xxxx.r2.dev
   ```
*(AWS S3 works identically—use your AWS region like `us-east-1` and `https://s3.us-east-1.amazonaws.com` as endpoint.)*

---

### How to Connect Each of the 8 Social Platforms

For all OAuth platforms below, the loop is identical:
1. Create a developer app on the platform -> paste the callback URL -> copy the ID + Secret into `.env`.
2. Restart `npm run dev`.
3. Open **`http://127.0.0.1:5173/social`** -> click **Connect `<platform>`** -> log in and approve!

#### 1. YouTube Shorts
- **Where:** [Google Cloud Console](https://console.cloud.google.com/)
- **Setup steps:**
  1. Create a new project -> go to **APIs & Services -> Library** -> enable **YouTube Data API v3**.
  2. Go to **OAuth consent screen** -> choose **External** -> fill app name/email -> add scopes `.../auth/youtube.upload` and `.../auth/youtube.readonly` -> **Important:** under **Test users**, add your own Google/YouTube email address (otherwise Google blocks personal apps in Testing mode!).
  3. Go to **Credentials -> Create Credentials -> OAuth client ID -> Web application**.
  4. Under **Authorized redirect URIs**, add:
     `http://127.0.0.1:3001/api/social/accounts/youtube/callback`
  5. Add to `.env`:
     ```env
     YOUTUBE_CLIENT_ID=your_google_client_id
     YOUTUBE_CLIENT_SECRET=your_google_client_secret
     ```
- **Good to know:** Unverified Google projects in Testing mode upload videos as **Private** until your app passes Google verification, which pairs well with `CLIPSMITH_SOCIAL_PRIVACY_LOCK=1` while testing. App-level default safety caps: `90` uploads/day & `9,000` API units.

#### 2. Facebook Reels (Pages only)
- **Where:** [Meta for Developers](https://developers.facebook.com/)
- **Setup steps:**
  1. Click **Create App** -> choose use cases/type supporting **Facebook Login for Business** (or Consumer/Business Pages publishing).
  2. Add the **Facebook Login** product -> in **Settings**, paste Valid OAuth Redirect URI:
     `http://127.0.0.1:3001/api/social/accounts/facebook/callback`
  3. Make sure you own/manage at least one **Facebook Page** (Meta does not allow third-party apps to publish Reels to personal profiles, only Pages).
  4. From **App Settings -> Basic**, copy your App ID and App Secret into `.env`:
     ```env
     META_APP_ID=your_meta_app_id
     META_APP_SECRET=your_meta_app_secret
     ```

#### 3. Instagram Reels
- **Prerequisite:** Uses the **same `META_APP_ID` and `META_APP_SECRET`** above, **PLUS**:
  1. Your Instagram account must be switched to a **Professional account (Creator or Business)** (free inside Instagram app settings).
  2. That Instagram Professional account must be **linked to a Facebook Page** that you manage.
  3. You must configure **Cloudflare R2 / AWS S3 (`CLIPSMITH_S3_*`)** above so Meta can pull the video over HTTPS.
- **Setup step:** In the same Meta App's **Valid OAuth Redirect URIs**, also add:
  `http://127.0.0.1:3001/api/social/accounts/instagram/callback`
- Permissions requested automatically: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`.

#### 4. TikTok Direct Post
- **Where:** [TikTok for Developers](https://developers.tiktok.com/)
- **Setup steps:**
  1. Create an app -> add products **Login Kit** and **Content Posting API** (`Direct Post`).
  2. Enable scopes `user.info.basic` and `video.publish`.
  3. Set Redirect URI to:
     `http://127.0.0.1:3001/api/social/accounts/tiktok/callback`
  4. Copy Client Key & Client Secret into `.env`:
     ```env
     TIKTOK_CLIENT_KEY=your_tiktok_client_key
     TIKTOK_CLIENT_SECRET=your_tiktok_client_secret
     TIKTOK_TRANSFER_MODE=FILE_UPLOAD
     ```
- **Good to know:** `FILE_UPLOAD` streams chunks directly from your PC (no S3/R2 needed). TikTok restricts public direct-posting to `SELF_ONLY` (private draft in your creator account) until your app passes TikTok's Content Posting audit.

#### 5. LinkedIn Video
- **Where:** [LinkedIn Developer Portal](https://www.linkedin.com/developers/)
- **Setup steps:**
  1. **Create app** -> associate it with a LinkedIn Company Page -> open the **Products** tab and request **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**.
  2. In the **Auth** tab, add Redirect URL:
     `http://127.0.0.1:3001/api/social/accounts/linkedin/callback`
  3. Add to `.env`:
     ```env
     LINKEDIN_CLIENT_ID=your_linkedin_client_id
     LINKEDIN_CLIENT_SECRET=your_linkedin_client_secret
     ```

#### 6. Meta Threads
- **Where:** [Meta for Developers](https://developers.facebook.com/)
- **Setup steps:**
  1. Create a Meta app with the **Threads API** use case (`threads_basic`, `threads_content_publish`, `threads_manage_insights`).
  2. Configure **Cloudflare R2 / AWS S3 (`CLIPSMITH_S3_*`)** (required because Threads also pulls via public HTTPS URL).
  3. Add Redirect Callback URL:
     `http://127.0.0.1:3001/api/social/accounts/threads/callback`
  4. Copy your Threads App ID & App Secret from Threads App Settings into `.env`:
     ```env
     THREADS_APP_ID=your_threads_app_id
     THREADS_APP_SECRET=your_threads_app_secret
     ```

#### 7. Bluesky (Easiest — No Developer App Needed!)
- **No `.env` keys required** (unless you run a custom ATProto server, in which case set `BLUESKY_PDS_BASE`).
- **How to connect:**
  1. In Bluesky, go to **Settings -> Privacy and Security -> App Passwords** and generate a new App Password (don't use your main login password!).
  2. In ClipSmith at `/social`, click **Connect Bluesky ATProto** and enter your handle (e.g. `yourname.bsky.social`) and App Password. ClipSmith uploads video blobs directly.

#### 8. X (Twitter) Video
- **Where:** [X Developer Portal](https://developer.x.com/)
- **Setup steps:**
  1. Create a Project & App -> open **User authentication settings**.
  2. Enable **OAuth 2.0**, select **Web App, Automated App or Bot** (Confidential client), set permissions to **Read and write**.
  3. Set Callback URI to:
     `http://127.0.0.1:3001/api/social/accounts/x/callback`
  4. Add OAuth 2.0 Client ID & Client Secret to `.env`:
     ```env
     X_CLIENT_ID=your_x_client_id
     X_CLIENT_SECRET=your_x_client_secret
     ```

### Publishing Workflow Once Connected
1. Open **`/social`** -> click sliders icon on any account to configure its default **Caption Template, Hashtags, Spacing between posts, and Privacy**.
2. Open any completed job -> review & **Approve** the clips you like -> scroll to the **Publish Matrix** -> preview the schedule plan -> click **Queue Publish**.
3. Open **`/publish`** to monitor live upload progress, retry/cancel queued posts, or click **Sync stats** to pull YouTube/Instagram/Facebook views and retention back into ClipSmith's learning memory!

---

## Part 3: Everything Else You Can Add or Connect to ClipSmith

ClipSmith comes with a full creator "Studio" and automation toolkit built in. Add only the ones you want!

### 3.1 Custom B-Roll Video Overlays (Studio Modal)
Open any clip on `/jobs/:id` and click **`Studio` -> `B-Roll`**:
- **Auto-suggest & Semantic Search:** Searches your local B-roll library by meaning & tags using ClipSmith's local CLIP embedding worker (`scripts/clip_embed.py`) and places cutaways/picture-in-picture overlays on quiet/filler gaps.

### 3.2 Brand Kits & 8 Caption Styles
Inside **`Studio` -> `Captions & Brand`** on any clip:
- Switch a single clip's subtitle look between `karaoke`, `bold`, `clean`, `pop`, `glow`, `box`, `highlight`, and `animated`.
- Create **Brand Kits** (custom brand colors, font name, uploaded logo PNG/WebP watermark, `.ttf`/`.otf` custom font, or intro/outro MP4 clips via API) and assign them to an entire job.

### 3.3 AI Voice-Over & Lip-Sync Dubbing
Inside **`Studio` -> `Voice-Over`**:
- Generates spoken narration (or translated dubbing) and mixes it over your clip while automatically ducking the original background audio (`-14 dB` by default).
- **Works out of the box** on Windows (Windows Speech SAPI), macOS (`say`), or Linux (`espeak-ng`), OR plug in higher-quality voices:
  - **Piper (local offline neural TTS):** install Piper and set `PIPER_BIN=C:\path\to\piper.exe`.
  - **NVIDIA NIM TTS (cloud neural voices):** set `NVIDIA_API_KEY=...` (and optionally `NVIDIA_TTS_URL`).
- **Lip-Sync Dubbing:** Check **Enable Wav2Lip dubbing** in Studio:
  - If you clone Wav2Lip locally and set `WAV2LIP_DIR=path\to\Wav2Lip` (+ optional `CLIPSMITH_WAV2LIP_CHECKPOINT`), ClipSmith runs neural mouth sync.
  - Otherwise, it uses its built-in Python envelope-viseme articulation fallback so the pipeline works locally without extra downloads.

### 3.4 Multi-Speaker Detection (Diarization) & Split-Screen Podcasts
- Enabled automatically (`CLIPSMITH_DIARIZE=1`): detects different speakers acoustically, labels transcript segments (`Speaker A`, `Speaker B`), adds a **Speaker filter** bar on the job page, and color-tints captions per speaker!
- **Optional upgrade:** Add `PYANNOTE_AUTH_TOKEN=your_huggingface_token` in `.env` if you want Pyannote neural diarization when installed in `.venv`.

### 3.5 Hermes AI Model Tuning & Vision
- If you install the **Hermes Agent CLI**:
  - Override the model or provider in `.env` with `HERMES_MODEL=...` and `HERMES_PROVIDER=...` (or pick a model dynamically per job in the New Job page!).
  - Set **`HERMES_VISION=1`** if your chosen Hermes model supports image inputs—ClipSmith generates 3×2 contact sheets of video keyframes and lets the AI actually *see* screen action, facial expressions, and text on screen while picking clips!
  - Visit **`/hermes`** to view how approvals, rejections, and view/retention stats train clip ranking—and run A/B calibration experiments or export/import/rollback weights!

### 3.6 Automatic "Drop-a-Video" Watch Folder
Record streams with OBS into a folder and let ClipSmith auto-ingest them cleanly once recording stops:
```bash
npm run watch -- ./recordings --dry-run   # preview what would be submitted
npm run watch -- ./recordings             # submit jobs and move processed files to ./recordings/processed/
```
*(Requires ClipSmith running in another terminal. Set `CLIPSMITH_TOKEN` if you configured a custom static token.)*

### 3.7 Webhooks (Connect Discord, Slack, n8n, Zapier, Make)
On **`/setup` -> `Automation, Plugins & Push Alerts`**:
- Add any external HTTPS endpoint (e.g., an n8n/Zapier webhook URL or your own server) and pick events like `job:completed,clip:rendered,publish:published`.
- ClipSmith signs every payload with an HMAC-SHA256 `X-ClipSmith-Signature` header and retries failed deliveries with backoff.
- *(Note: Localhost/private webhook URLs are blocked by default for security unless you explicitly set `CLIPSMITH_ALLOW_PRIVATE_URLS=1`.)*

### 3.8 Browser Push Notifications
On **`/setup` -> `Automation, Plugins & Push Alerts`**:
- Click **Enable browser push** and allow notifications so your browser alerts you the moment long VODs finish rendering or clips fail/publish, then verify with **Test push**.

### 3.9 Custom Plugins (JavaScript or Sandboxed WebAssembly)
Extend ClipSmith's pipeline (`pre_ingest`, `post_transcribe`, `pre_score`, `post_render`, `pre_publish`) without editing core code:
- Drop `.mjs` plugin files or folders with `plugin.json` (including sandboxed `"sandbox": "wasm"` WebAssembly modules) into `data/plugins/` (or point `CLIPSMITH_PLUGIN_DIR` anywhere you like).
- Click **Reload plugins** on `/setup` to hot-reload them.
- Full developer guide: [docs/PLUGINS.md](docs/PLUGINS.md).

### 3.10 Drive ClipSmith from Claude Desktop, Cursor, or Terminal (MCP + CLI)
- **Headless CLI** (automate from scripts/cron without opening a browser):
  ```bash
  npm run cli -- run "D:\Videos\stream.mp4" --wait
  npm run cli -- clips <jobId> --status approved
  npm run cli -- export <jobId> --scope approved --out ./pack.zip
  ```
- **Native MCP Server** (let AI assistants create jobs, cut/triage clips, suggest B-roll, generate voice-overs, render, and export):
  - **Local STDIO mode** (point Claude Desktop / Cursor MCP config at `node /path/to/repo/scripts/mcp-stdio.mjs` or `npm run mcp`).
  - **HTTP `/mcp` endpoint** (`http://127.0.0.1:3001/mcp`): protect remote/agent access with scoped tokens in `.env` (e.g. `CLIPSMITH_TOKENS=tok_agent:mcp|read`) or dynamic OAuth 2.1 registration (`/oauth/register`). See [docs/API.md](docs/API.md) for all routes & tools.

### 3.11 Backups, Team Mode / SSO, Metrics & Docker/Kubernetes
- **Back up everything safely:**
  On `/setup`, click **Create backup**, or run:
  ```bash
  npm run backup -- --out ../clipsmith-backups/latest
  npm run restore -- ../clipsmith-backups/latest --force   # stop server first when restoring!
  ```
  Remember to also save your `%LOCALAPPDATA%\ClipSmith\social-vault.key` file if you connected social accounts.
- **Turn on Team Workspaces & SSO (optional):**
  ClipSmith uses single-user zero-login mode by default. To invite editors/publishers/viewers with role-based permissions (`owner`, `editor`, `publisher`, `viewer`), timestamped clip review comments, audit logs, and Google/Okta OIDC or SAML 2.0 login, set `CLIPSMITH_MULTI_USER=1` and your `CLIPSMITH_OIDC_*` / `CLIPSMITH_SAML_*` settings in `.env`.
- **Monitoring / Dashboards:** Scrape Prometheus metrics at `/metrics` or inspect OpenTelemetry spans at `/api/traces`.
- **Server / Cloud Deployment:** Ready-to-use `Dockerfile`, Kubernetes YAML (`deploy/k8s/clipsmith.yaml`), and Helm chart (`deploy/helm/clipsmith`) are included.

---

## Quick Troubleshooting

| Symptom | Plain-English Fix |
|---|---|
| Social Connect button says **`setup env`** | You haven't pasted that platform's Client ID & Secret into `.env` yet (or forgot to restart `npm run dev` after saving `.env`). |
| Social login fails with **`redirect_uri_mismatch`** | Make sure your developer app's Redirect URI matches **character-for-character** what `/social` -> *OAuth & .env Setup Checklist* shows (including `127.0.0.1` vs `localhost` and port `:3001`). |
| **Instagram** says "No accounts found" | Your Instagram account must be a **Creator or Business** account *and* connected to a Facebook Page you admin, and `CLIPSMITH_S3_*` must be set. |
| **Clips uploaded as Private** even when I picked Public | `CLIPSMITH_SOCIAL_PRIVACY_LOCK=1` is protecting your channel! Set it to `0` in `.env` and restart when ready for public uploads. |
| **`npm run dev` fails on Whisper/Python** | Delete the `.venv` folder and run `npm run dev` again so `uv` rebuilds it cleanly. Check `/setup` for red indicators. |
| **YouTube link download fails** | Update `yt-dlp` (`yt-dlp -U`) and ensure **Deno** (or Node JS runtime) is available if YouTube requires JS extraction. |
| **"Private / loopback URL blocked"** for local streams/webhooks | For safety, ClipSmith blocks `127.0.0.1` / LAN URLs in jobs and webhooks. Set `CLIPSMITH_ALLOW_PRIVATE_URLS=1` in `.env` only if you trust your local network targets. |
