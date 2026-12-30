import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, History } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiRequest } from "@/lib/queryClient";
import type { AuditEntry } from "@shared/schema";

const PAGE_SIZE = 50;

const LABELS: Record<string, string> = {
  "upload": "Upload",
  "connection.saved": "Connection saved",
  "connection.secret_deleted": "Secret deleted",
  "connection.key_rotated": "Encryption key rotated",
  "connection.tested": "Connection tested",
  "access.first_admin": "First admin set up",
  "access.changed": "Access changed",
  "categories.updated": "Categories updated",
  "categories.reset": "Categories reset",
  "categories.checked": "Categories read from Workday",
  "settings.mfa_changed": "Two-step requirement changed",
};

function summary({ action, details }: AuditEntry): string {
  if (action === "upload") {
    const counts = details.totalSuccess === undefined
      ? "" : `: ${details.totalSuccess} succeeded, ${details.totalFailed} failed`;
    return `${details.totalFiles} file(s) to ${details.tenantName}${counts}`;
  }
  if (action === "access.changed") return `${details.user}: ${details.from} → ${details.to}`;
  if (action === "access.first_admin") return `${details.user} became admin`;
  if (action === "connection.saved") {
    const changed = [...(details.changed ?? []), ...(details.secretReplaced ? ["secret"] : []), ...(details.refreshTokenReplaced ? ["refresh token"] : [])];
    return `${details.tenantName}${changed.length ? ` (changed: ${changed.join(", ")})` : ""}`;
  }
  if (action === "settings.mfa_changed") return details.requireMfa ? "Now required" : "No longer required";
  if (action === "connection.tested") return details.message || details.endpoint;
  if (action === "connection.key_rotated") return `${details.from} → ${details.to}`;
  if (action === "categories.updated" || action === "categories.checked") return `${details.count} categories`;
  return "";
}

export function HistoryTab() {
  const [expanded, setExpanded] = useState<number | null>(null);
  const { data, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ["/api/audit"],
    initialPageParam: 0,
    queryFn: async ({ pageParam }): Promise<AuditEntry[]> => {
      const response = await apiRequest("GET", `/api/audit${pageParam ? `?before=${pageParam}` : ""}`);
      return (await response.json()).entries;
    },
    getNextPageParam: (last) => (last.length === PAGE_SIZE ? last[last.length - 1].id : undefined),
  });
  const entries = data?.pages.flat() ?? [];

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">History</h2>
        <p className="text-sm text-muted-foreground">Uploads, connection changes and tests, and access changes. Entries cannot be edited here.</p>
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      {data && entries.length === 0 && (
        <Card className="border border-card-border">
          <CardContent className="flex flex-col items-center py-16">
            <History className="w-8 h-8 text-muted-foreground mb-3" />
            <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
          </CardContent>
        </Card>
      )}
      {entries.map((entry) => {
        const files: any[] = entry.action === "upload" ? entry.details.files ?? [] : [];
        const open = expanded === entry.id;
        return (
          <Card key={entry.id} className="border border-card-border" data-testid={`row-audit-${entry.id}`}>
            <button
              type="button"
              className="w-full text-left px-4 py-3 flex items-start gap-3"
              onClick={() => setExpanded(open ? null : entry.id)}
              disabled={!files.length}
            >
              <span className="w-4 shrink-0 mt-0.5">
                {files.length > 0 && (open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />)}
              </span>
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium">{LABELS[entry.action] ?? entry.action}</span>
                  {entry.outcome !== "success" && <Badge variant="destructive" className="text-[10px]">{entry.outcome}</Badge>}
                </span>
                <span className="block text-sm text-muted-foreground break-words">{summary(entry)}</span>
                <span className="block text-xs text-muted-foreground">{entry.actor} · {new Date(entry.at).toLocaleString()}</span>
              </span>
            </button>
            {open && (
              <>
                <Separator />
                <div className="px-4 py-2">
                  <p className="text-xs text-muted-foreground font-mono mb-2 break-all">Endpoint: {entry.details.endpoint}</p>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-xs">File</TableHead>
                        <TableHead className="text-xs">Worker ID</TableHead>
                        <TableHead className="text-xs">Category</TableHead>
                        <TableHead className="text-xs">Result</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {files.map((file, i) => (
                        <TableRow key={i}>
                          <TableCell className="text-xs font-medium break-all">{file.filename}</TableCell>
                          <TableCell className="text-xs font-mono">{file.workerId}</TableCell>
                          <TableCell className="text-xs">{file.category}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{file.message ?? "Not completed"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </Card>
        );
      })}
      {hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>Load older entries</Button>
        </div>
      )}
    </div>
  );
}
