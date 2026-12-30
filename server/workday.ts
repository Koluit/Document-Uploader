import { z } from "zod";
import { WORKER_ID_TYPE_VALUES, DOCUMENT_CATEGORY_ID_TYPES, type WorkdayAuthType } from "@shared/schema";
import { HttpError } from "./errors";

export interface WorkdayConnection {
  authType: WorkdayAuthType;
  tenantUrl: string;
  tenantName: string;
  apiVersion: string;
  username: string;
  clientId: string;
  secret: string;
  refreshToken?: string;
}

export type FetchLike = typeof fetch;

const idTypes = DOCUMENT_CATEGORY_ID_TYPES.map((t) => t.value) as [string, ...string[]];

export const uploadFileSchema = z.object({
  filename: z.string().min(1).max(500),
  contentType: z.string().min(1).max(200),
  base64Data: z.string().min(1).regex(/^[A-Za-z0-9+/]+={0,2}$/, "File content must be base64"),
  workerId: z.string().min(1).max(200),
  workerIdType: z.enum(WORKER_ID_TYPE_VALUES),
  documentCategoryId: z.string().min(1).max(200),
  documentCategoryIdType: z.enum(idTypes),
  comment: z.string().max(4000).optional(),
});

export type UploadFile = z.infer<typeof uploadFileSchema>;

/** Returns the origin of a Workday tenant URL, or throws. */
export function normalizeTenantUrl(value: string, allowLocalhost: boolean): string {
  const invalid = new HttpError(400, "Invalid tenant URL. Use the HTTPS address of your workday.com or myworkday.com host, without a path.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid;
  }
  const host = url.hostname.toLowerCase();
  const isLocal = allowLocalhost && host === "localhost";
  const isWorkday = /^([a-z0-9-]+\.)+(workday|myworkday)\.com$/.test(host);
  if (
    url.protocol !== "https:" || !(isWorkday || isLocal) || (url.port && !isLocal) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash
  ) {
    throw invalid;
  }
  return url.origin;
}

export function buildEndpoint(connection: WorkdayConnection): string {
  return `${connection.tenantUrl}/ccx/service/${encodeURIComponent(connection.tenantName)}/Staffing/${encodeURIComponent(connection.apiVersion)}`;
}

// Characters XML 1.0 does not allow at all.
const XML_FORBIDDEN = new RegExp("[^\\t\\n\\r\\u0020-\\uD7FF\\uE000-\\uFFFD\\u{10000}-\\u{10FFFF}]", "gu");

export function escapeXml(value: string): string {
  return value
    .replace(XML_FORBIDDEN, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function envelopeFor(connection: WorkdayConnection, content: string): string {
  const security = connection.authType === "oauth"
    ? ""
    : `<wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <wsse:UsernameToken>
        <wsse:Username>${escapeXml(connection.username)}@${escapeXml(connection.tenantName)}</wsse:Username>
        <wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">${escapeXml(connection.secret)}</wsse:Password>
      </wsse:UsernameToken>
    </wsse:Security>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"
  xmlns:bsvc="urn:com.workday/bsvc">
  <env:Header>${security}</env:Header>
  <env:Body>${content}
  </env:Body>
</env:Envelope>`;
}

function envelope(connection: WorkdayConnection, body: string): string {
  return envelopeFor(connection, `
    <bsvc:Put_Worker_Document_Request bsvc:Add_Only="true" bsvc:version="${escapeXml(connection.apiVersion)}">${body}
    </bsvc:Put_Worker_Document_Request>`);
}

export function buildUploadXml(file: UploadFile, connection: WorkdayConnection): string {
  return envelope(connection, `
      <bsvc:Worker_Document_Data>
        <bsvc:Filename>${escapeXml(file.filename)}</bsvc:Filename>${file.comment ? `
        <bsvc:Comment>${escapeXml(file.comment)}</bsvc:Comment>` : ""}
        <bsvc:File>${escapeXml(file.base64Data)}</bsvc:File>
        <bsvc:Document_Category_Reference>
          <bsvc:ID bsvc:type="${escapeXml(file.documentCategoryIdType)}">${escapeXml(file.documentCategoryId)}</bsvc:ID>
        </bsvc:Document_Category_Reference>
        <bsvc:Worker_Reference>
          <bsvc:ID bsvc:type="${escapeXml(file.workerIdType)}">${escapeXml(file.workerId)}</bsvc:ID>
        </bsvc:Worker_Reference>
        <bsvc:Content_Type>${escapeXml(file.contentType)}</bsvc:Content_Type>
      </bsvc:Worker_Document_Data>`);
}

/**
 * Reduces text from Workday to a short message with nothing sensitive in it:
 * configured secrets, the access token and long encoded runs are removed.
 */
function safeText(text: string, sensitive: (string | undefined)[]): string {
  let result = text;
  for (const value of sensitive) {
    if (!value) continue;
    result = result.split(escapeXml(value)).join("[redacted]").split(value).join("[redacted]");
  }
  return result.replace(/[A-Za-z0-9+/=_-]{40,}/g, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** Redirects are never followed, so credentials cannot be forwarded to another host. */
async function send(fetchImpl: FetchLike, url: string, init: RequestInit, deadline?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(120_000);
  const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout;
  const response = await fetchImpl(url, { ...init, redirect: "manual", signal });
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new HttpError(502, "Workday responded with a redirect, which is not followed. Check the tenant URL.");
  }
  return response;
}

async function requestAccessToken(fetchImpl: FetchLike, connection: WorkdayConnection, deadline?: AbortSignal): Promise<string> {
  const url = `${connection.tenantUrl}/ccx/oauth2/${encodeURIComponent(connection.tenantName)}/token`;
  const basic = Buffer.from(`${connection.clientId}:${connection.secret}`).toString("base64");
  let response: Response;
  try {
    response = await send(fetchImpl, url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: connection.refreshToken ?? "" }).toString(),
    }, deadline);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "Could not reach the Workday OAuth token endpoint.");
  }

  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const details = safeText(
      [payload?.error, payload?.error_description ?? payload?.message].filter((v) => typeof v === "string").join(": "),
      [connection.secret, connection.refreshToken, connection.clientId, basic],
    );
    throw new HttpError(502, `Workday OAuth token request failed (HTTP ${response.status})${details ? `: ${details}` : ""}.`);
  }
  if (typeof payload?.access_token !== "string" || !payload.access_token) {
    throw new HttpError(502, "Workday OAuth token response did not contain an access token.");
  }
  return payload.access_token;
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Workday's stated reason for refusing a request, with anything sensitive removed. */
function describeRejection(response: Response, body: string, sensitive: (string | undefined)[]): string {
  const fault = body.match(/<(?:[\w.-]+:)?faultstring\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?faultstring>/i)?.[1];
  const reason = unescapeXml(fault || response.headers.get("www-authenticate") || "no reason given");
  return safeText(reason, sensitive);
}

async function soapHeaders(fetchImpl: FetchLike, connection: WorkdayConnection, deadline?: AbortSignal) {
  const token = connection.authType === "oauth" ? await requestAccessToken(fetchImpl, connection, deadline) : undefined;
  const headers: Record<string, string> = {
    "Content-Type": "text/xml;charset=UTF-8",
    SOAPAction: "urn:com.workday/bsvc/Staffing#Put_Worker_Document",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return { headers, token };
}

const signInMethod = (connection: WorkdayConnection) =>
  connection.authType === "oauth" ? "OAuth" : "ISU username and password";

export async function testConnection(fetchImpl: FetchLike, connection: WorkdayConnection): Promise<string> {
  const { headers, token } = await soapHeaders(fetchImpl, connection);
  // Workday's X-Validate-Only header validates this SOAP request without persisting tenant data.
  headers["X-Validate-Only"] = "1";

  let response: Response;
  let text: string;
  try {
    response = await send(fetchImpl, buildEndpoint(connection), { method: "POST", headers, body: envelope(connection, "") });
    text = await response.text();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "Could not reach the Workday Staffing SOAP endpoint. Check the tenant URL and network access.");
  }

  const authFailure = response.status === 401 || response.status === 403
    || /(invalid_client|invalid_grant|authentication failed|invalid credentials|invalid user(?:name)?|invalid password|not authorized|unauthori[sz]ed|access denied|security violation)/i.test(text);
  if (authFailure) {
    const reason = describeRejection(response, text, [connection.secret, connection.refreshToken, connection.clientId, token]);
    throw new HttpError(502, `Workday's Staffing SOAP endpoint rejected the request. Sign-in method: ${signInMethod(connection)}${token ? " (access token was issued)" : ""}. HTTP ${response.status}. Workday said: ${reason}`);
  }
  if (!/<(?:[\w.-]+:)?Envelope\b/i.test(text)) {
    throw new HttpError(502, `The Workday endpoint responded with HTTP ${response.status}, but did not return a SOAP response. Check the tenant URL and API version.`);
  }
  return "Workday did not reject the sign-in on an empty test request, and nothing was uploaded. This does not confirm that a document upload will be accepted.";
}

/** How long one upload request may spend on Workday in total. */
const UPLOAD_DEADLINE_MS = 4 * 60_000;

export async function uploadDocuments(
  fetchImpl: FetchLike,
  connection: WorkdayConnection,
  files: UploadFile[],
  deadline: AbortSignal = AbortSignal.timeout(UPLOAD_DEADLINE_MS),
) {
  const { headers, token } = await soapHeaders(fetchImpl, connection, deadline);
  const endpoint = buildEndpoint(connection);
  const results: { filename: string; success: boolean; message: string }[] = [];

  for (const file of files) {
    if (deadline.aborted) {
      results.push({ filename: file.filename, success: false, message: "Not sent: this batch ran out of time. Upload it again." });
      continue;
    }
    try {
      const response = await send(fetchImpl, endpoint, { method: "POST", headers, body: buildUploadXml(file, connection) }, deadline);
      const text = await response.text();
      if (response.ok) {
        // A sign-in or maintenance page can also answer 200, so look for Workday's SOAP reply.
        const accepted = /<(?:[\w.-]+:)?Envelope\b/i.test(text) && !/<(?:[\w.-]+:)?Fault\b/i.test(text);
        results.push(accepted
          ? { filename: file.filename, success: true, message: "Document uploaded successfully" }
          : { filename: file.filename, success: false, message: "Workday did not confirm this upload. Check Workday before uploading it again." });
        continue;
      }
      const reason = describeRejection(response, text, [connection.secret, connection.refreshToken, token, file.base64Data]);
      results.push({
        filename: file.filename,
        success: false,
        message: `HTTP ${response.status}: ${reason} (Sign-in method used: ${signInMethod(connection)})`,
      });
    } catch (error) {
      results.push({
        filename: file.filename,
        success: false,
        message: error instanceof HttpError ? error.message
          : deadline.aborted ? "This batch ran out of time while sending. Check Workday before uploading it again."
          : "Network error while contacting Workday",
      });
    }
  }
  return results;
}

/** Read-only: lists the document category IDs Workday holds, using the Integrations service. */
export async function fetchWorkdayCategories(fetchImpl: FetchLike, connection: WorkdayConnection) {
  const { headers, token } = await soapHeaders(fetchImpl, connection);
  delete headers.SOAPAction;
  const endpoint = `${connection.tenantUrl}/ccx/service/${encodeURIComponent(connection.tenantName)}/Integrations/${encodeURIComponent(connection.apiVersion)}`;
  const types = [];
  for (const idType of ["Document_Category_ID", "Document_Category__Workday_Owned__ID"]) {
    types.push(await getReferences(fetchImpl, connection, endpoint, headers, token, idType));
  }
  return types;
}

async function getReferences(
  fetchImpl: FetchLike,
  connection: WorkdayConnection,
  endpoint: string,
  headers: Record<string, string>,
  token: string | undefined,
  idType: string,
) {
  const items: { name: string; id: string }[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const body = envelopeFor(connection, `
    <bsvc:Get_References_Request bsvc:version="${escapeXml(connection.apiVersion)}">
      <bsvc:Request_Criteria>
        <bsvc:Reference_ID_Type>${idType}</bsvc:Reference_ID_Type>
      </bsvc:Request_Criteria>
      <bsvc:Response_Filter>
        <bsvc:Page>${page}</bsvc:Page>
        <bsvc:Count>999</bsvc:Count>
      </bsvc:Response_Filter>
    </bsvc:Get_References_Request>`);
    const response = await send(fetchImpl, endpoint, { method: "POST", headers, body });
    const xml = await response.text();
    if (!response.ok || !/Get_References_Response/.test(xml)) {
      const reason = describeRejection(response, xml, [connection.secret, connection.refreshToken, connection.clientId, token]);
      return { idType, items, error: `HTTP ${response.status}: ${reason}` };
    }
    totalPages = Number(xml.match(/<(?:[\w.-]+:)?Total_Pages>(\d+)/)?.[1] || 1);
    for (const [, attributes, entry] of Array.from(xml.matchAll(/<(?:[\w.-]+:)?Reference_ID(\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Reference_ID>/g))) {
      const data = entry.match(/<(?:[\w.-]+:)?Reference_ID_Data\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?Reference_ID_Data>/)?.[1] || "";
      const id = data.match(/<(?:[\w.-]+:)?ID(?:\s[^>]*)?>([^<]*)</)?.[1];
      // Workday may label an entry with only its object type, which is not a usable name.
      const name = Array.from(`${entry} ${attributes || ""}`.matchAll(/Descriptor="([^"]*)"/g), (m) => m[1])
        .find((d) => !/^Document Category( \(Workday Owned\))?$/i.test(d)) || "";
      if (id) items.push({ name: unescapeXml(name), id: unescapeXml(id) });
    }
    page++;
  } while (page <= totalPages && page <= 20);
  return { idType, items };
}
