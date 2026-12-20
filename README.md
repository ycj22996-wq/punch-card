# Membership Book (`punchcard`)

**Your shop's own book of the customers who come back.**

A self-hosted membership book for small shops. It runs on a machine you
control (your own computer, your own Pi node), keeps the customer list in a
local SQLite database, and gives the owner a private back office. No account,
no subscription to someone else's server, no central service.

- **Runtime dependencies:** zero — Node.js standard library only
- **Node.js:** >= 22.5.0 (it uses the built-in `node:sqlite` module)
- **License:** MIT — see [LICENSE](LICENSE)

---

## What it does

- **Customers & visits** — record who comes back, with a short note per visit.
- **Recall** — after N days, see who has not come back yet and reach out.
- **One card per customer** — a card page they can open on their phone, plus a
  QR code.
- **Private back office** — staff sign in with a PIN. The customer list,
  contact details and exports live behind that PIN.
- **Backups you control** — one consistent snapshot per day, kept in your own
  volume, with a one-click restore.
- **Your data stays with you** — the database lives in a Docker volume on the
  machine you control. There is no analytics and no telemetry in this app.

## Run it

### With Docker (recommended)

```bash
docker build -t punchcard .
docker run -d --name punchcard \
  -p 8970:8970 \
  -v punchcard-data:/data \
  -e PUNCHCARD_STORE_NAME="Your Shop" \
  punchcard
```

Open `http://localhost:8970/`. On a fresh instance the first-run **setup page**
asks for your shop name and the staff PIN you want to use.

### Without Docker

```bash
npm start        # node --disable-warning=ExperimentalWarning server.js
npm run smoke    # acceptance script (talks to a running instance)
```

## Configuration

Everything is optional — the defaults are fine for a single shop. Copy
`.env.example` to `.env` and edit it.

| Variable | Default | Meaning |
|---|---|---|
| `PUNCHCARD_PORT` | `8970` | HTTP port |
| `PUNCHCARD_LISTEN_ADDR` | `0.0.0.0` | Bind address |
| `PUNCHCARD_DATA_DIR` | `/data` | Where the SQLite database lives |
| `PUNCHCARD_STORE_NAME` | *(empty)* | Pre-fills the setup page |
| `PUNCHCARD_LOCALE` | `en` | UI language (`en`, `zh`, …) |
| `PUNCHCARD_BACKUP_ENABLED` | `true` | Daily backups on/off |
| `PUNCHCARD_BACKUP_DIR` | `<data dir>/backups` | Where snapshots are written |
| `PUNCHCARD_BACKUP_KEEP` | `7` | How many snapshots to keep |
| `PUNCHCARD_BACKUP_INTERVAL_HOURS` | `24` | Snapshot interval |
| `PUNCHCARD_PI_ENABLED` | `false` | Enable the optional Pi identity hook |
| `PUNCHCARD_PI_IDENTITY_SECRET` | *(empty)* | Server-side key for signed Pi identity assertions |
| `PUNCHCARD_RECORD_AMOUNTS` | `false` | Record amounts at all (off by default) |

> **`.env` files are not part of the published container image** — see
> [`.dockerignore`](.dockerignore). Never commit a real `.env`; `.gitignore`
> in this repository blocks them.

## Security notes

- The staff PIN is **never stored in plaintext**. It is hashed with **scrypt**
  and kept in the database (`settings.pin_hash`). The setup flow only runs
  once, on a fresh instance — there is no `PUNCHCARD_ADMIN_PIN` environment
  variable and the app never reads one.
- Repeated wrong PINs are counted **server-side and persisted** in the
  database; the app throttles by attempt, by source and in total. A correct
  PIN is always let through, so a lockout can never lock the owner out.
- **Restore never restores permissions**: restoring a backup keeps your
  current PIN and shop settings.
- The staff back office is **not reachable from the public internet** in the
  published deployment — the gateway returns 404 for staff routes and for
  `/login`, `/setup` and `/healthz`. Staff work happens on the machine or the
  local network.
- `GET /healthz` reports **aggregate counts** (how many customers and visits
  exist). It is meant for a container health check, not for the public
  internet.
- `lib/config.js` contains a fixed developer wallet address used for
  subscription fees. It ships with the app package on purpose, so that every
  installation uses the same one.

## Project layout

```
server.js          HTTP entry point: setup, login, routing
lib/               application modules
lib/db.js          schema, migrations, settings
lib/backup.js      snapshot / prune / restore
lib/auth.js        PIN hashing and tokens
lib/pinlock.js     failed-attempt counting and lockout
lib/piidentity.js  server-verified Pi identity assertions
lib/routes-public.js   customer-facing routes
lib/routes-staff.js    staff back-office routes
lib/privacy.js     privacy wording used in the UI
```

## Third-party code

- `lib/vendor-qrcode.js` — **QR Code Generator for JavaScript**,
  Copyright (c) 2009 Kazuhiko Arase, MIT licensed. The original notice is
  kept verbatim at the top of the file. "QR Code" is a registered trademark of
  DENSO WAVE INCORPORATED. It is vendored so the build needs no network and
  no npm dependencies.

## Contributing

Issues and pull requests are welcome. Please run `npm run smoke` against a
scratch instance before submitting a change, and keep `.env` out of commits.

## License

MIT — see [LICENSE](LICENSE).
