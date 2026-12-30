import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Info, Save, Settings, Shield, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { buildEndpointUrl } from "@/lib/config";
import type { ConnectionView, WorkdayAuthType } from "@shared/schema";

const EMPTY = {
  authType: "basic" as WorkdayAuthType,
  tenantUrl: "",
  tenantName: "",
  apiVersion: "v43.1",
  username: "",
  clientId: "",
};

type Form = typeof EMPTY;

function toForm(saved: ConnectionView | null): Form {
  if (!saved) return EMPTY;
  const { authType, tenantUrl, tenantName, apiVersion, username, clientId } = saved;
  return { authType, tenantUrl, tenantName, apiVersion, username, clientId };
}

export function ConnectionTab() {
  const { data, error } = useQuery<{ connection: ConnectionView | null }>({ queryKey: ["/api/connection"] });

  if (error) return <p className="text-sm text-destructive text-center">{error.message}</p>;
  if (!data) return <p className="text-sm text-muted-foreground text-center">Loading…</p>;
  return <ConnectionForm saved={data.connection} />;
}

function ConnectionForm({ saved }: { saved: ConnectionView | null }) {
  const { toast } = useToast();
  const [form, setForm] = useState<Form>(() => toForm(saved));
  const [secret, setSecret] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [refreshToken, setRefreshToken] = useState("");
  const [replacingToken, setReplacingToken] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  useEffect(() => {
    setForm(toForm(saved));
  }, [saved?.updatedAt]);

  const isBasic = form.authType === "basic";
  const secretLabel = isBasic ? "Password" : "OAuth Client Secret";
  const identity = (f: Form) => JSON.stringify([
    f.authType, f.tenantUrl.trim().replace(/\/+$/, ""), f.tenantName.trim(),
    f.authType === "basic" ? f.username.trim() : "", f.authType === "oauth" ? f.clientId.trim() : "",
  ]);
  const identityChanged = !saved || identity(form) !== identity(toForm(saved));
  const needsSecret = identityChanged || !saved?.secretSet;
  const showSecretInput = needsSecret || replacing;
  const showTokenInput = needsSecret || replacingToken;
  const dirty = identityChanged || form.apiVersion !== saved?.apiVersion || secret !== "" || refreshToken !== "";
  const complete = !!(
    form.tenantUrl.trim() && form.tenantName.trim() && form.apiVersion.trim()
    && (isBasic ? form.username.trim() : form.clientId.trim())
    && (!needsSecret || (secret && (isBasic || refreshToken)))
  );

  const update = (changes: Partial<Form>) => {
    setForm((current) => ({ ...current, ...changes }));
    setTestResult(null);
  };

  const applyResponse = async (response: Response) => {
    queryClient.setQueryData(["/api/connection"], await response.json());
    queryClient.invalidateQueries({ queryKey: ["/api/connection/status"] });
    queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
    setSecret("");
    setReplacing(false);
    setRefreshToken("");
    setReplacingToken(false);
    setTestResult(null);
  };

  const save = useMutation({
    mutationFn: async () => {
      // Sent directly (not as mutation variables) so the secret is not kept in the query cache.
      await applyResponse(await apiRequest("PUT", "/api/connection", {
        ...form,
        secret: secret || undefined,
        refreshToken: isBasic ? undefined : refreshToken || undefined,
      }));
    },
    onSuccess: () => toast({ title: "Settings Saved", description: "The shared Workday connection has been updated." }),
    onError: (e) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  const deleteSecret = useMutation({
    mutationFn: async () => applyResponse(await apiRequest("DELETE", "/api/connection/secret")),
    onSuccess: () => toast({ title: "Secret Deleted", description: "Uploads are paused until a new secret is saved." }),
    onError: (e) => toast({ title: "Could not delete", description: e.message, variant: "destructive" }),
  });

  const test = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/test-connection");
      return (await response.json()) as { message: string };
    },
    onMutate: () => setTestResult(null),
    onSuccess: ({ message }) => setTestResult({ success: true, message }),
    onError: (e) => setTestResult({ success: false, message: e.message }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/audit"] }),
  });

  const busy = save.isPending || test.isPending || deleteSecret.isPending;

  return (
    <div className="max-w-xl mx-auto space-y-6">
      <Card className="border border-card-border">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Shield className="w-4 h-4 text-primary" />
            Shared Workday Connection
          </CardTitle>
          <CardDescription>
            Everyone with access uploads through this one connection.
          </CardDescription>
        </CardHeader>
        <Separator />
        <CardContent className="pt-6">
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (complete && dirty && !busy) save.mutate();
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="authType">Credential Option</Label>
              <Select value={form.authType} disabled={busy} onValueChange={(v) => { update({ authType: v as WorkdayAuthType }); setSecret(""); setRefreshToken(""); }}>
                <SelectTrigger id="authType" data-testid="select-auth-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="basic">Username and password (ISU)</SelectItem>
                  <SelectItem value="oauth">OAuth API Client</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tenantUrl">Tenant URL</Label>
              <Input id="tenantUrl" data-testid="input-tenant-url" disabled={busy}
                placeholder="https://wd5-impl-services1.workday.com"
                value={form.tenantUrl} onChange={(e) => update({ tenantUrl: e.target.value })} />
              <p className="text-xs text-muted-foreground">
                HTTPS address on a workday.com or myworkday.com domain, without a path
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tenantName">Tenant Name</Label>
              <Input id="tenantName" data-testid="input-tenant-name" disabled={busy} placeholder="your_tenant"
                value={form.tenantName} onChange={(e) => update({ tenantName: e.target.value })} />
            </div>
            {isBasic ? (
              <div className="space-y-2">
                <Label htmlFor="username">Username (ISU)</Label>
                <Input id="username" data-testid="input-username" disabled={busy} autoComplete="off" placeholder="ISU_Username"
                  value={form.username} onChange={(e) => update({ username: e.target.value })} />
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="clientId">OAuth Client ID</Label>
                <Input id="clientId" data-testid="input-oauth-client-id" disabled={busy} autoComplete="off"
                  value={form.clientId} onChange={(e) => update({ clientId: e.target.value })} />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="secret">{secretLabel}</Label>
              {showSecretInput ? (
                <div className="flex gap-2">
                  <Input id="secret" data-testid="input-secret" type="password" autoComplete="new-password" disabled={busy}
                    value={secret} onChange={(e) => { setSecret(e.target.value); setTestResult(null); }} />
                  {!needsSecret && (
                    <Button type="button" variant="ghost" onClick={() => { setReplacing(false); setSecret(""); }}>Cancel</Button>
                  )}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="secondary" className="gap-1.5" data-testid="badge-secret-set">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {secretLabel} is set
                  </Badge>
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setReplacing(true)} data-testid="button-replace-secret">
                      Replace
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button type="button" variant="outline" size="sm" disabled={busy} className="gap-2 text-destructive hover:text-destructive" data-testid="button-delete-secret">
                          <Trash2 className="w-4 h-4" />
                          Delete
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete the saved secret?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Nobody will be able to upload until an admin saves a new one.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => deleteSecret.mutate()} data-testid="button-confirm-delete-secret">Delete</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              )}
              {saved?.secretSet && identityChanged && (
                <p className="text-xs text-muted-foreground">
                  Enter it again because the tenant, authentication method, username or client ID changed.
                </p>
              )}
              {saved?.secretProblem && (
                <p className="text-xs text-destructive" role="alert">{saved.secretProblem}</p>
              )}
            </div>
            {!isBasic && (
              <div className="space-y-2">
                <Label htmlFor="refreshToken">OAuth Refresh Token</Label>
                {showTokenInput ? (
                  <div className="flex gap-2">
                    <Input id="refreshToken" data-testid="input-oauth-refresh-token" type="password" autoComplete="new-password" disabled={busy}
                      value={refreshToken} onChange={(e) => { setRefreshToken(e.target.value); setTestResult(null); }} />
                    {!needsSecret && (
                      <Button type="button" variant="ghost" onClick={() => { setReplacingToken(false); setRefreshToken(""); }}>Cancel</Button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant="secondary" className="gap-1.5" data-testid="badge-refresh-token-set">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Refresh token is set
                    </Badge>
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setReplacingToken(true)} data-testid="button-replace-refresh-token">
                      Replace
                    </Button>
                  </div>
                )}
              </div>
            )}
            {!isBasic && (
              <p className="text-xs text-muted-foreground">
                Uses the tenant API Client for Integrations token endpoint. Generate the refresh token through Manage Refresh Tokens for Integrations for the ISU; use a non-expiring token if your tenant allows it. Delete removes both the client secret and the refresh token.
              </p>
            )}
            <div className="space-y-2">
              <Label htmlFor="apiVersion">API Version</Label>
              <Input id="apiVersion" data-testid="input-api-version" placeholder="v43.1" disabled={busy}
                value={form.apiVersion} onChange={(e) => update({ apiVersion: e.target.value })} />
              <p className="text-xs text-muted-foreground">
                The Workday web services API version (e.g., v43.1, v42.0, v40.1). Check your tenant's supported versions.
              </p>
            </div>

            {buildEndpointUrl(form) && (
              <div className="bg-muted rounded-lg p-3 space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Constructed Endpoint URL</p>
                <p className="text-xs font-mono break-all text-foreground" data-testid="text-endpoint-url">
                  {buildEndpointUrl(form)}
                </p>
              </div>
            )}

            <Separator />

            <p className="text-xs text-muted-foreground">
              Test Connection uses the saved connection. It checks authentication and the Staffing endpoint with a validate-only request and does not upload a document.
            </p>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs text-muted-foreground" data-testid="text-save-state">
                {dirty
                  ? (complete ? "Unsaved changes" : "Complete the required connection fields")
                  : saved && `Saved by ${saved.updatedBy} on ${new Date(saved.updatedAt).toLocaleDateString()}`}
              </p>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={() => test.mutate()} disabled={dirty || !saved?.secretSet || busy} className="gap-2" data-testid="button-test-connection">
                  {test.isPending ? <Settings className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                  {test.isPending ? "Testing…" : "Test Connection"}
                </Button>
                <Button type="submit" disabled={!complete || !dirty || busy} className="gap-2" data-testid="button-save-config">
                  <Save className="w-4 h-4" />
                  Save Settings
                </Button>
              </div>
            </div>
            {testResult && (
              <p role="status" aria-live="polite" data-testid="connection-test-result"
                className={`text-sm ${testResult.success ? "text-green-700 dark:text-green-400" : "text-destructive"}`}>
                {testResult.message}
              </p>
            )}
          </form>
        </CardContent>
      </Card>

      <Card className="border border-card-border">
        <CardContent className="pt-6">
          <div className="flex items-start gap-3">
            <Info className="w-5 h-5 text-muted-foreground mt-0.5 shrink-0" />
            <div>
              <p className="text-sm font-medium">About credential storage</p>
              <p className="text-sm text-muted-foreground mt-1">
                The connection is stored on the server. The password, or client secret and refresh token, are encrypted before they are saved and is never sent back to any browser; you can only replace or delete them. Uploads go through the server, which adds the credentials itself. Documents are not stored.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
