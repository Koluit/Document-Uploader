import { z } from "zod";
import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const workdayAuthTypeSchema = z.enum(["basic", "oauth"]);
export type WorkdayAuthType = z.infer<typeof workdayAuthTypeSchema>;

export const TENANT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const API_VERSION_PATTERN = /^v\d{1,3}\.\d{1,2}$/;

/** Connection settings an admin submits. Secrets are write-only: omit them to keep the stored ones. */
export const connectionInputSchema = z.object({
  authType: workdayAuthTypeSchema,
  tenantUrl: z.string().trim().min(1, "Tenant URL is required").max(300),
  tenantName: z.string().trim().regex(TENANT_NAME_PATTERN, "Tenant name may only contain letters, numbers, underscores and hyphens"),
  apiVersion: z.string().trim().regex(API_VERSION_PATTERN, "API version must look like v43.1"),
  username: z.string().trim().max(256).default(""),
  clientId: z.string().trim().max(512).default(""),
  secret: z.string().min(1).max(2048).optional(),
  /** OAuth only; write-only like `secret`. */
  refreshToken: z.string().min(1).max(4096).optional(),
}).superRefine((config, ctx) => {
  if (config.authType === "basic" && !config.username) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["username"], message: "Username is required" });
  }
  if (config.authType === "oauth" && !config.clientId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["clientId"], message: "OAuth Client ID is required" });
  }
});

export type ConnectionInput = z.infer<typeof connectionInputSchema>;

/** What an admin can read back. Never contains the password or client secret. */
export interface ConnectionView {
  authType: WorkdayAuthType;
  tenantUrl: string;
  tenantName: string;
  apiVersion: string;
  username: string;
  clientId: string;
  /** For OAuth this covers both the client secret and the refresh token. */
  secretSet: boolean;
  secretProblem: string | null;
  updatedAt: string;
  updatedBy: string;
}

export const USER_ROLES = ["admin", "uploader"] as const;
export type UserRole = typeof USER_ROLES[number];

export interface CurrentUser {
  id: string;
  email: string | null;
  role: UserRole | null;
}

/** `GET /api/me` */
export interface SessionUser extends CurrentUser {
  secondFactorVerified: boolean;
  mfaRequired: boolean;
}

/** `GET|PUT /api/settings` */
export const settingsSchema = z.object({ requireMfa: z.boolean() });
export type AppSettings = z.infer<typeof settingsSchema>;

export interface ManagedUser extends CurrentUser {
  createdAt: string;
}

export interface AuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  outcome: string;
  details: Record<string, any>;
}

export interface FileUploadItem {
  id: string;
  name: string;
  size: number;
  type: string;
  base64Data?: string;
  status: "pending" | "converting" | "ready" | "uploading" | "success" | "error";
  errorMessage?: string;
}

export interface UploadFilePayload {
  filename: string;
  contentType: string;
  base64Data: string;
  workerId: string;
  workerIdType: string;
  documentCategoryId: string;
  documentCategoryIdType: string;
  comment?: string;
}

/** Limits for one upload request. The client splits larger selections into several. */
export const MAX_UPLOAD_FILES = 50;
/** Total decoded size of the files in one request, and so also the largest single file. */
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

export interface UploadRequest {
  files: UploadFilePayload[];
}

export interface UploadResult {
  filename: string;
  success: boolean;
  message: string;
}

export interface UploadResponse {
  results: UploadResult[];
  totalSuccess: number;
  totalFailed: number;
}

export const DOCUMENT_CATEGORY_ID_TYPES = [
  { value: "Document_Category_ID", label: "Document Category ID (Custom)" },
  { value: "Document_Category__Workday_Owned__ID", label: "Document Category ID (Workday Owned)" },
  { value: "WID", label: "Workday ID (WID)" },
] as const;

export type DocumentCategoryIdType = typeof DOCUMENT_CATEGORY_ID_TYPES[number]["value"];

export interface CategoryMapping {
  name: string;
  id: string;
  idType?: DocumentCategoryIdType;
  description?: string;
  inactive?: boolean;
  usage?: string;
}

export const DEFAULT_CATEGORIES: CategoryMapping[] = [
  { name: "Pay Stub", id: "DC_PAYSTUB", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Tax Form", id: "DC_TAX_FORM", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Offer Letter", id: "DC_OFFER_LETTER", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Resume/CV", id: "DC_RESUME", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Performance Review", id: "DC_PERFORMANCE_REVIEW", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Certification", id: "DC_CERTIFICATION", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "License", id: "DC_LICENSE", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Identification Document", id: "DC_IDENTIFICATION", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Employment Contract", id: "DC_CONTRACT", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
  { name: "Other", id: "DC_OTHER", idType: "Document_Category_ID", description: "", inactive: false, usage: "" },
];

export const WORKER_ID_TYPE_VALUES = ["Employee_ID", "Contingent_Worker_ID", "WID"] as const;

export const categorySchema = z.object({
  name: z.string().trim().min(1).max(200),
  id: z.string().trim().min(1).max(200),
  idType: z.enum(["Document_Category_ID", "Document_Category__Workday_Owned__ID", "WID"]).default("Document_Category_ID"),
  description: z.string().max(2000).default(""),
  inactive: z.boolean().default(false),
  usage: z.string().max(500).default(""),
});

// ---- Database tables ----

export const appUsers = pgTable("app_users", {
  id: text("id").primaryKey(), // Clerk user ID
  email: text("email"), // verified primary email only
  role: text("role").$type<UserRole>(), // null = access pending
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Single shared Workday connection (always id = 1). */
export const workdayConnection = pgTable("workday_connection", {
  id: integer("id").primaryKey(),
  authType: text("auth_type").$type<WorkdayAuthType>().notNull(),
  tenantUrl: text("tenant_url").notNull(),
  tenantName: text("tenant_name").notNull(),
  apiVersion: text("api_version").notNull(),
  username: text("username").notNull(),
  clientId: text("client_id").notNull(),
  // AES-256-GCM envelope; null when the secret has been deleted.
  secretCiphertext: text("secret_ciphertext"),
  secretIv: text("secret_iv"),
  secretTag: text("secret_tag"),
  keyVersion: text("key_version"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").notNull(),
});

export const documentCategories = pgTable("document_categories", {
  position: integer("position").primaryKey(),
  categoryId: text("category_id").notNull().unique(),
  name: text("name").notNull(),
  idType: text("id_type").$type<DocumentCategoryIdType>().notNull(),
  description: text("description").notNull(),
  inactive: boolean("inactive").notNull(),
  usage: text("usage").notNull(),
});

/** Admin-controlled settings (always id = 1). No row means two-step is not required. */
export const appSettings = pgTable("app_settings", {
  id: integer("id").primaryKey(),
  requireMfa: boolean("require_mfa").notNull(),
});

export const auditEvents = pgTable("audit_events", {
  id: serial("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  actorId: text("actor_id").notNull(),
  actorEmail: text("actor_email"),
  action: text("action").notNull(),
  outcome: text("outcome").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>().notNull(),
}, (table) => [index("audit_events_action_idx").on(table.action)]);
