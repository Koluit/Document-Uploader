# Employee Document Uploader

Bulk upload documents to worker profiles in Workday.

## Set up your own copy

These steps assume you run the project on Replit.

1. Import this repository into Replit and run `npm install`.
2. Add a PostgreSQL database, then run `npm run db:push`.
3. Set up Replit-managed Clerk sign-in. It provides `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `VITE_CLERK_PUBLISHABLE_KEY`.
4. In the Clerk settings, turn on two-step verification (set it to required) for both Development and Production.
5. Add these secrets:
   - `INITIAL_ADMIN_EMAIL`: the email of your first admin.
   - `WORKDAY_ENCRYPTION_KEY`: run `openssl rand -base64 32` and use the output. Use a different value for production.
6. Start the app, sign up with that email, verify it and complete two-step verification. You are now the admin.
7. In **Admin > Connection**, enter your Workday details. In **Admin > Categories**, run **Sync from Workday**.

## The first admin

`INITIAL_ADMIN_EMAIL` only works while the app has no admin. After that, admins manage access in **Admin > People**, and the last admin cannot be removed. Add the secret before the first person needs admin access; without it nobody can become the first admin.
