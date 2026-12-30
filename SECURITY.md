# Security policy

Document Uploader handles Workday credentials and employee documents, so we take
vulnerability reports seriously.

## Reporting a vulnerability

**Please do not open a public GitHub issue for security problems.**

Instead, report it privately through GitHub:
**Security** tab > **Report a vulnerability** on this repository.

Please include what you found and where, steps to reproduce it, and the impact
you believe it has. Never include real employee data, documents or credentials.

We aim to acknowledge reports within 3 business days and to share a fix plan
within 14 days. We will credit you in the release notes unless you prefer
otherwise.

## Scope

In scope: this repository's code, including sign-in and roles, credential
storage, the Workday requests, and file parsing.

Out of scope: Workday, Clerk and hosting providers themselves, and deployments
you run yourself (though misconfiguration that our docs encourage is in scope).

## Supported versions

Security fixes are made on the `main` branch. Please run the latest version.

## Hardening tips for operators

- Use a dedicated Integration System User that can add worker documents and
  nothing else it doesn't need.
- Keep `WORKDAY_ENCRYPTION_KEY` in a secrets manager, and use a different one
  for each environment.
- Turn on multi-factor authentication in Clerk and **Require two-step verification** in
  Admin > People (it is off by default), and restrict who can sign up.
- Run behind one reverse proxy that overwrites the `X-Forwarded-*` headers.
- Give most people the Uploader role, and review **Admin > History** regularly.
- Rotate the Workday password or client secret and refresh token on a schedule.
- History contains filenames and worker IDs. Protect database backups accordingly.
