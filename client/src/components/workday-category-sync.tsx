import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { CategoryMapping, DocumentCategoryIdType } from "@shared/schema";
import { apiRequest, queryClient } from "@/lib/queryClient";

interface TypeResult {
  idType: DocumentCategoryIdType;
  items: Array<{ name: string; id: string }>;
  error?: string;
}

type SyncMode = "replace" | "append";

interface Props {
  // Whether a connection with a stored secret exists.
  configured: boolean;
  // Saves the Workday list and returns a summary to show.
  onSync: (incoming: CategoryMapping[], mode: SyncMode) => Promise<string>;
}

export function WorkdayCategorySync({ configured, onSync }: Props) {
  const [isSyncing, setIsSyncing] = useState(false);
  const [mode, setMode] = useState<SyncMode>("replace");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState("");

  const sync = async () => {
    setIsSyncing(true);
    setSummary("");
    setError("");
    try {
      const response = await apiRequest("POST", "/api/check-categories");
      const result = await response.json();
      queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
      const types: TypeResult[] = result.types;
      const failed = types.find((t) => t.error);
      // A partial list must never replace the saved one.
      if (failed) throw new Error(`${failed.idType}: ${failed.error}. Your categories were not changed.`);
      const incoming = types.flatMap((t) =>
        t.items.map((item) => ({
          name: item.name,
          id: item.id,
          idType: t.idType,
          description: "",
          inactive: false,
          usage: "",
        }))
      );
      if (incoming.length === 0) throw new Error("Workday returned no categories. Your categories were not changed.");
      setSummary(await onSync(incoming, mode));
    } catch (err: any) {
      setError(err.message || "Unable to sync Workday categories.");
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <Card className="border border-card-border">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <RefreshCw className="w-4 h-4 text-primary" />
          Sync from Workday
        </CardTitle>
        <CardDescription>
          Pull document categories and their IDs from Workday using the saved connection. Nothing is changed in Workday.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-4">
          <span className="text-sm font-medium">Sync mode:</span>
          {(["replace", "append"] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="syncMode"
                checked={mode === value}
                onChange={() => setMode(value)}
                className="accent-primary"
                data-testid={`radio-sync-${value}`}
              />
              <span className="text-sm">{value === "replace" ? "Replace existing" : "Add to existing"}</span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Replace removes categories Workday does not return, including ones you added by hand. Descriptions, usage and
          inactive settings are kept for matching IDs.
        </p>
        <Button
          className="gap-2"
          onClick={sync}
          disabled={!configured || isSyncing}
          data-testid="button-sync-categories"
        >
          <RefreshCw className={`w-4 h-4 ${isSyncing ? "animate-spin" : ""}`} />
          {isSyncing ? "Syncing…" : "Sync from Workday"}
        </Button>
        {!configured && (
          <p className="text-xs text-muted-foreground">Save the connection on the Connection tab first.</p>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {summary && <p role="status" className="text-sm text-green-700 dark:text-green-400">{summary}</p>}
      </CardContent>
    </Card>
  );
}
