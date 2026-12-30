# Document Uploader

**Free, open-source bulk upload of employee documents into Workday.**

Drop in a folder of files, check who each one belongs to, and send them all to
the right worker profiles. Every file gets its own result, and admins get a
history of who uploaded what.

Built by [Koluit](https://koluit.com). Licensed under [Apache 2.0](LICENSE).

> Document Uploader is an independent project and is not affiliated with,
> endorsed by or sponsored by Workday, Inc.

> [!IMPORTANT]
> **This tool writes to employee records.** It is provided as is, without
> warranty (see the [LICENSE](LICENSE)). Do your own security review, start in a
> sandbox or implementation tenant, and try a few files before a large batch.
> The app cannot undo an upload: mistakes have to be removed in Workday.

![Review tab with a worker, category and comment for each file](docs/screenshots/review.png)

| Results | Upload history |
| --- | --- |
| ![Results for each file](docs/screenshots/results.png) | ![History of uploads and admin changes](docs/screenshots/history.png) |

*Screenshots use made-up data.*

## Features

- **Bulk upload.** Drag in files or a whole folder. Larger selections are split
  into batches for you.
- **Worker ID from the filename.** `12345_offer_letter.pdf` is matched to worker
  `12345`. You can edit any ID before uploading.
- **Review before anything is sent.** Set the ID type (Employee ID, Contingent
  Worker ID or WID), category and comment per file, or apply a category or
  comment to many files at once.
- **A result for every file.** One bad worker ID doesn't stop the rest, and
  Workday's reason is shown for each failure.
- **Document categories from your tenant.** Sync them from Workday, or import a
  CSV or Excel list.
- **Two ways to connect.** Integration System User (ISU) password, or OAuth with
  an API Client for Integrations.
- **Built for sensitive files.** Uploaders never see the Workday credentials,
  which are encrypted at rest with AES-256-GCM. The app does not store documents.
  Admins can require two-step verification.
- **Roles and history.** Admin and Uploader roles, plus a record of uploads,
  connection changes and access changes.

## How it works

```
Browser ──(files + details)──> API server ──(SOAP: Put_Worker_Document)──> Workday
                                   │
                                   └──> PostgreSQL: roles, encrypted connection,
                                        categories, history (no documents)
```

Each file is sent as a separate `Put_Worker_Document` request to Workday's
Staffing web service, with `Add_Only` set, so the app only asks Workday to add
documents and never to change existing ones.

## Workday setup

Use a dedicated integration user with the least access that works.

1. **Create an Integration System User (ISU)** and an integration system
   security group for it.
2. **Grant access to add worker documents.** Workday documents worker documents
   under the *Worker Data: Add Worker Documents* and *Worker Data: Edit and
   Delete Worker Documents* domains. To see which security your tenant needs for
   `Put_Worker_Document`, open the **Public Web Services** report and use
   **Security > View Web Service Operations Security Groups** on the Staffing
   service. Category sync also needs `Get_References` in the Integrations service.
3. **Activate pending security policy changes.**
4. **For OAuth**, register an **API Client for Integrations** in your tenant and
   generate a refresh token for the ISU with **Manage Refresh Tokens for
   Integrations**. Clients registered on Workday's Developer Site use a different
   flow and will not work here.

## Running it

You need Node.js 20.19 or newer, PostgreSQL, and a [Clerk](https://clerk.com)
application for sign-in.

> **Clerk and two-step verification.** Two-step verification is off by default
> (see [Turn on two-step verification](#turn-on-two-step-verification)). To use
> it, multi-factor authentication must be turned on in Clerk. For production apps
> on your own Clerk account, Clerk includes it in its paid plan, not the free
> one. Check [Clerk's pricing](https://clerk.com/pricing).

### On your own machine or server

Commands are for macOS, Linux or WSL on Windows.

```bash
git clone https://github.com/Koluit/Document-Uploader.git
cd Document-Uploader
npm ci
cp .env.example .env     # then fill it in
npm run db:push          # create the database tables
npm run dev              # http://localhost:5000
```

For production, build once and start the server:

```bash
npm run build
npm start
```

Production notes:

- Serve it over HTTPS behind **one** reverse proxy that **overwrites** the
  `X-Forwarded-Host`, `X-Forwarded-For` and `X-Forwarded-Proto` headers.
- With a production Clerk key, the app expects Clerk at `clerk.<the app's host>`.
  If the app runs at `docs.example.com`, set the Clerk production domain to
  `docs.example.com`, not `example.com`.
- `VITE_CLERK_PUBLISHABLE_KEY` is built into the web app, so rebuild after
  changing it.
- The proxy must accept request bodies of at least 45 MB and allow requests that
  run for 5 minutes.

### On Replit

The project was built on Replit, which can manage Clerk for you.

1. Import the repository, run `npm install` in the Shell and add a PostgreSQL database.
2. Set up Replit-managed Clerk sign-in in the Auth pane. It provides the three
   Clerk keys.
3. Add `WORKDAY_ENCRYPTION_KEY` and `INITIAL_ADMIN_EMAIL` as Secrets, not in
   `.replit`, so copies of your project don't inherit them. Use a different
   encryption key for production.
4. Run `npm run db:push` in the Shell, then press **Run**.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `WORKDAY_ENCRYPTION_KEY` | Yes | Encrypts the saved Workday credentials. `v1:` followed by the output of `openssl rand -base64 32`. If you lose it, you re-enter the credentials |
| `INITIAL_ADMIN_EMAIL` | First run | The verified email address that becomes the first admin. Without it nobody can become the first admin. Ignored once an admin exists |
| `CLERK_SECRET_KEY` | Yes | Clerk secret key |
| `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY` | Yes | Clerk publishable key, for the server and the web app |
| `VITE_CLERK_PROXY_URL` | No | Clerk proxy URL, if you use one. Replit sets this |
| `PORT` | No | Defaults to `5000` |

### First steps in the app

1. Sign up with the `INITIAL_ADMIN_EMAIL` address and verify it. You are now the
   admin.
2. For a published app, [turn on two-step verification](#turn-on-two-step-verification).
3. In **Admin > Connection**, enter your tenant URL, tenant name and credentials,
   save, then **test the connection**.
4. In **Admin > Categories**, sync from Workday. The categories that ship with
   the app are examples, and their IDs probably don't exist in your tenant.
5. In **Admin > People**, give colleagues the Uploader role after they sign up.

### Turn on two-step verification

It is off by default, so a password or social sign-in alone is enough until an
admin turns it on. Turn it on before entering Workday details in a published app,
which handles employee documents.

1. In the Clerk dashboard for that environment, enable **Authenticator
   application** and **Backup codes**. On Replit, publish first, then switch the
   dashboard to Production.
2. In the app, add two-step verification under **Account settings > Security**,
   then sign out and in.
3. Turn on **Require two-step verification** in **Admin > People**.

## Good to know

- **Limits:** 30 MB per file here. Workday applies its own file type and size limits.
- **Uploading the same file twice** can create two documents in Workday. If a
  result says to check Workday first, do that before retrying.
- **A connection test** checks sign-in only. It does not prove the ISU may upload.
- **One company, one tenant** per installation.

## Development

```bash
npm run check                       # type check
export DATABASE_URL=postgresql://…  # tests use a temporary schema in this database
npm test                            # API and security tests, with a mocked Workday
CHROMIUM_PATH=/path/to/chrome npm run test:browser
```

[`replit.md`](replit.md) describes the architecture and
[`threat_model.md`](threat_model.md) the security design.

## Contributing and security

Bug reports, fixes and ideas are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Need help?

Document Uploader is free to use. If you'd like help with setup, Workday
security configuration or a custom version, [Koluit can help](https://koluit.com/contact).

## License

Copyright 2026 Koluit LLC. Licensed under the [Apache License, Version 2.0](LICENSE).
See [NOTICE](NOTICE) for attribution, trademarks and third-party software.
