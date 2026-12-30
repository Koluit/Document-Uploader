---
name: Workday OAuth client credentials
description: Authentication details for Workday's tenant API Client for Integrations flow.
---

Workday has distinct API client registration paths:

- Tenant **Register API Client for Integrations** clients use tenant-specific token endpoints such as `{tenantHost}/ccx/oauth2/{tenant}/token` and are used by traditional integrations. Workday Admin Guide examples for this client type show refresh-token grants tied to an ISU.
- Developer Site **API Clients** use Workday Extend authorization and API Gateway endpoints. Workday's Client Credentials documentation explicitly requires registering the client on the Developer Site and creating a Client Credentials Mapping.

**Why:** The client labels and credential fields overlap, but the grant type, token endpoint, and API endpoint differ. Combining one client's grant with the other client's endpoint can produce a generic OAuth `400 Invalid request`.

**How to apply:** Identify where the API Client was registered before choosing the OAuth request. Match the configured grant and token URL to that registration; don't assume `client_credentials` is valid at the tenant `/ccx/oauth2` endpoint.

For this app, the user confirmed the client was registered as a tenant **API Client for Integrations**. Use the tenant refresh-token grant for that OAuth option; don't switch to the Developer Site client-credentials flow unless the user explicitly asks to migrate to the API Gateway.
