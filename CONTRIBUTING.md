# Contributing to Document Uploader

Thanks for helping. The most useful contributions are:

- Bug reports from real tenants and API versions, with anything sensitive removed
- Self-hosting improvements, so it runs well outside Replit
- Fixes, tests and documentation

For a larger change, please open an issue first so we can agree on the approach.

## Ground rules

- **Never post or commit real employee data, documents, tenant names, credentials
  or screenshots that show them.** That includes issues and test files.
- Never log or store secrets, document content or raw Workday responses.
- Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Getting set up

See [Running it](README.md#running-it). Before opening a pull request:

```bash
npm run check
npm test
npm run build
```

If you change a screen, also run `npm run test:browser` (see
[Development](README.md#development)).

`package-lock.json` must only point at `registry.npmjs.org`. Some hosts rewrite
those addresses to an internal mirror, which breaks `npm ci` for everyone else.

## Pull requests

- Keep each one focused on one change, and explain why it is needed.
- Add a test for behavior you change.
- By submitting a contribution, you agree it is licensed under the
  [Apache License 2.0](LICENSE), as described in Section 5 of the license.
