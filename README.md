# Amethyst

A self-hosted personal portfolio built for makers, welders, and fabricators. Post your projects with photos, YouTube embeds, and full markdown writeups. Everything is managed through a private admin dashboard — no external CMS, no cloud accounts, no subscriptions.

---

## Features

### Public Site
- **Home page** — Editable hero, bio, and skills section. All content is changed from the dashboard with no code edits required.
- **Projects** — Full project list with tag-based filtering. Each project supports a thumbnail, photo gallery, YouTube embed, and a complete markdown writeup.
- **Hub** — A private bookmarks page for self-hosted services (Jellyfin, Nextcloud, Plex, Portainer, etc.) with auto-fetched favicons. Visible to any logged-in user. Each link has a green or red dot for whether it answers right now.
- **Your apps** — SkyBit, ComicOrbit, AstroFit, NitroLog, LunarPage and VoidBox sit at the top of the Hub with their own icons, at `localhost` on their usual ports (7070, 7080, 7090, 7100, 7110, 8010). `localhost` only opens on the server itself, so for phones change each address under **Dashboard → Hub** to the server's IP or domain, or hide the ones you don't run.
- **Sign in with Amethyst** — turn on shared login under **Dashboard → System** and paste its secret into the other apps' admin pages. Their login pages then get a **Sign in with Amethyst** button that signs in the account with the same username. Apps on your Hub go straight through; any other address asks first.
- **Animated cyberpunk UI** — Circuit board background, neon glows, scan effects, and a glitch animation on the hero title.
- **Fully responsive** — Works on desktop and mobile. The admin dashboard has a slide-out drawer on small screens.

### Admin Dashboard
- **System** — **Public or private site** (private: visitors only get the sign-in page; home, projects and their pictures need an account), update notice (checks Docker Hub once a day, sends nothing about you), shared login, backups, and your recent sign-ins with **Sign out everywhere else**.
- **Backups** — a copy of the database every night (the last 7, in `/data/backups`), plus **Download backup** (database and uploaded pictures in one `.tar`) and restore from a file or a saved copy. A copy is saved before every restore, so it can be undone.
- **Projects** — Create, edit, and delete projects. Upload thumbnail and gallery photos directly (no external hosting needed). YouTube URL auto-parses into an embed.
- **Home Page Editor** — Change your name, badge text, hero lines, bio, skills list, email, and GitHub link. Updates the live site instantly.
- **Hub Manager** — Add, edit, and reorder links to self-hosted services. Favicon is auto-fetched from the service URL.
- **Second step** — optional, for anyone, on their **Account** page: a passkey (Face ID, a fingerprint, Windows Hello) or 6-digit codes from an authenticator app. Only new devices are asked. Passkeys need an https address; codes work everywhere. The same page lists your devices and can send a notification when a new one signs in or someone keeps guessing your password.
- **Users** — Create additional accounts (admin or regular user). Only admins can access the dashboard; regular users can only access the Hub.

### Access Levels
| Page | Public | Logged-in User | Admin |
|---|---|---|---|
| Home, Projects | ✓ (public site) / — (private site) | ✓ | ✓ |
| Hub | — | ✓ | ✓ |
| Dashboard | — | — | ✓ |

On a **private** site there is no home page: signed-out visitors are sent to sign in, the Hub becomes the main page for everyone signed in (admins too; the dashboard is a click away, and its sidebar has **Open Hub**). The Hub still needs an account, as always. Switch it under **Dashboard → System → Who can see this site**. Sign in with Amethyst keeps working for your apps either way.

---

## Quick Start with Docker

The recommended way to run Amethyst. No environment variables required.

```bash
docker run -d \
  --name amethyst \
  --restart always \
  -p 3000:3000 \
  -v amethyst-data:/data \
  -v amethyst-uploads:/app/public/uploads \
  rayderc/amethyst:latest
```

Then open `http://your-server:3000/setup` to create your admin account.

**Create the admin account before you put it on the internet.** Until one exists, whoever opens the site first becomes the admin.

The Docker image is for 64-bit Intel and AMD machines (`linux/amd64`). On ARM, such as a Raspberry Pi, build it yourself with `docker build -t amethyst .` from a copy of this repo; that hasn't been tested.

---

## Docker Compose

```yaml
services:
  amethyst:
    image: rayderc/amethyst:latest
    container_name: amethyst
    restart: always
    ports:
      - 3000:3000
    volumes:
      - ./data:/data
      - ./uploads:/app/public/uploads
```

```bash
docker compose up -d
```

---

## Environment Variables

All variables are optional. The app runs out of the box with no configuration.

| Variable | Default | Description |
|---|---|---|
| `SESSION_SECRET` | auto-generated | Cookie encryption key (min 32 chars). If unset, a random one is made and kept in `/data`, so sign-ins survive restarts. |
| `DATABASE_PATH` | `/data/amethyst.db` | Path to the SQLite database inside the container. |
| `SESSION_COOKIE_SECURE` | (unset) | Unset: the login cookie is secure whenever the request came over HTTPS (X-Forwarded-Proto), so LAN http sign-in still works. `true`/`false` forces it. |

### Example with fixed session secret

```yaml
services:
  amethyst:
    image: rayderc/amethyst:latest
    container_name: amethyst
    restart: always
    ports:
      - 3000:3000
    environment:
      - SESSION_SECRET=   # paste the output of: openssl rand -hex 32
    volumes:
      - ./data:/data
      - ./uploads:/app/public/uploads
```

### Optional: the assistant

Admins get an **Assistant** page that chats with an AI model running on your own hardware through [Ollama](https://ollama.com). Without Ollama the page just says it isn't answering, and the rest of Amethyst works normally.

1. Run Ollama where Amethyst can reach it. The easiest way is a container in the same compose file:

   ```yaml
     ollama:
       image: ollama/ollama:latest
       container_name: ollama
       restart: always
       volumes:
         - ./ollama:/root/.ollama
   ```

2. Open the Assistant's model settings and download a model. The default, `qwen3:14b`, needs about 12 GB of free memory. Pick a smaller one, such as `qwen3:4b`, on a small server.

| Variable | Default | Description |
|---|---|---|
| `OLLAMA_URL` | `http://ollama:11434` | Where Ollama is |
| `SEARXNG_URL` | unset | A [SearXNG](https://github.com/searxng/searxng) address with JSON output on, for web search |
| `AI_DOCKER_URL`, `AI_DOCKER_TOKEN` | unset | A small private service that lists and restarts containers. It isn't part of this repo, so leave these unset |

### Locked out of the second step

Another admin can turn it off on the **Users** page (Edit). If nobody can get in, run this on the server:

```bash
docker exec -u node amethyst node reset-second-step.mjs <username>
```

### Optional: disk health

The **Server health** card shows whether your apps answer. To add disk health, copy `scripts/disk-health.sh` to the server that has the disks, install `smartmontools`, and run it every hour as root with Amethyst's data folder as its argument. The script's first lines have a ready-made cron line.

`scripts/server-status.sh` adds disk space and backups the same way, every 5 minutes: you get an alert when a disk is 95% full, when a USB backup stick is unplugged, and when a backup fails or hasn't worked for 30 hours. Its first lines say what to give it.

---

## Volumes

| Path | Contains |
|---|---|
| `/data` | SQLite database (`amethyst.db`) |
| `/app/public/uploads` | Uploaded images, served at `/uploads/*` |

Mount both as volumes so data survives container updates.

---

## Reverse Proxy (NGINX)

```nginx
server {
    listen 443 ssl;
    server_name portfolio.example.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```


---

## Updating

```bash
docker pull rayderc/amethyst:latest
docker compose down && docker compose up -d
```

Database and uploads are preserved in volumes — nothing is lost on update.

---

## Running Locally

**Prerequisites:** Node.js 20+, npm

```bash
git clone https://github.com/RayderC/Amethyst.git
cd Amethyst
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), then navigate to `/setup` to create your admin account.

---

## First-Time Setup

1. Start the app (Docker or `npm run dev`)
2. Go to `/setup` — create your admin account (only works before any user exists)
3. Log in at `/login`
4. **Dashboard → Home Page** — set your name, bio, hero text, and skills
5. **Dashboard → Projects → New Project** — add your first project
6. Toggle **"Feature on home page"** to show it on the front page
7. **Dashboard → Hub** — add links to your self-hosted services

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | [Next.js 16](https://nextjs.org/) (App Router + Pages API Routes) |
| Language | TypeScript 5 |
| Database | SQLite via [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) |
| Auth | [iron-session](https://github.com/vvo/iron-session) (encrypted cookie sessions) |
| Markdown | [react-markdown](https://github.com/remarkjs/react-markdown) + remark-gfm |
| Styling | Custom CSS with CSS custom properties |
| Container | Docker (`linux/amd64`) |

---

## Project Structure

```
app/
  components/        Shared UI — Navigation, ProjectCard, MarkdownEditor,
                     CircuitBackground, FooterAuth
  dashboard/         Protected admin pages — projects, home editor, hub, users
  hub/               Private service links page (any logged-in user)
  projects/          Public project list and detail pages
  page.tsx           Home page (server-rendered, reads config from DB)
  layout.tsx         Root layout — circuit canvas, dynamic metadata

pages/api/           API routes (Next.js Pages Router)
  login / logout / user / register / setup
  projects/          CRUD for portfolio projects
  sessions/          CRUD for hub service links
  site-config        Home page content
  users/             User management
  favicon            Favicon proxy (direct fetch → Google fallback)

lib/
  db.ts              SQLite connection, schema migrations, helpers
  session.ts         iron-session config
  siteConfig.ts      Default site content (overridden by DB values)
  url.ts             URL normalization helpers

public/uploads/      Uploaded images (gitignored, mounted as Docker volume)
```

---

## License

MIT
