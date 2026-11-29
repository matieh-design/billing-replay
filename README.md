# Billing Replay

A TypeScript application for checking contracts and metered usage against invoices and the revenue ledger. Built for the Finance Engineer Cup using fictional RelayCloud records.

**[Open the published close](https://billing-replay.vercel.app/workspace?snapshot=published#summary)** · [Download the supported journal entries](https://billing-replay.vercel.app/api/assets?path=October%20results%2FOctober%20journal%20entries.xlsx) · [Rerun a period](Run%20instructions.md)

Start in **Summary** for the findings and proposed corrections. **Billing** traces each variance to its contract and usage. **Period close** explains the revenue impact and exports a formula-driven Excel workbook. **Actions** shows the recommended next steps and any decisions awaiting evidence.

## Run locally

Use Node 24 and PostgreSQL. From the repo:

```sh
npm ci
cp .env.example .env
```

Set `DATABASE_URL` in `.env` to your own database. For Neon, set `DATABASE_URL_UNPOOLED` to its direct connection for migrations.

```sh
node --env-file=.env db/migrate.cjs
npm run dev
```

Open [local Settings](http://127.0.0.1:3000/workspace#settings) to import your first period. To also load the judges’ published case, run these commands in a second terminal using a directory **outside** the checkout:

```sh
node scripts/assets.cjs restore ../billing-replay-data https://billing-replay.vercel.app
node --env-file=.env scripts/assets.cjs import ../billing-replay-data
```

Refresh [the local app](http://127.0.0.1:3000) after importing. Later imports and contract reviews use this database. The hosted shared workspace uses Neon.

## Build and delivery

The browser entry points and HTTP endpoints are TypeScript. The client reconciles the selected period using the source records returned by the API. PostgreSQL stores uploaded periods, review decisions, and file contents. The published close has a separate read-only archive, so changes in the shared workspace cannot change the contest submission.

Run `npm run typecheck`, `npm test`, and `npm run build`. CI exercises the import, reconciliation and export workflows with generated data in disposable PostgreSQL. Passing commits on `main` advance to `production`, which Vercel deploys and the release workflow checks.
