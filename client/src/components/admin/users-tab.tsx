import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useCurrentUser } from "@/hooks/use-current-user";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { ManagedUser, UserRole } from "@shared/schema";

export function UsersTab() {
  const { toast } = useToast();
  const { data: currentUser } = useCurrentUser();
  const { data, error } = useQuery<{ users: ManagedUser[] }>({ queryKey: ["/api/users"] });

  const setRole = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: UserRole | null }) => {
      const response = await apiRequest("PUT", `/api/users/${encodeURIComponent(id)}/role`, { role });
      return response.json();
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["/api/users"], result);
      queryClient.invalidateQueries({ queryKey: ["/api/me"] });
      queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
      toast({ title: "Access Updated" });
    },
    onError: (e) => toast({ title: "Could not change access", description: e.message, variant: "destructive" }),
  });

  const users = data?.users ?? [];

  return (
    <Card className="border border-card-border max-w-3xl mx-auto">
      <CardHeader>
        <CardTitle className="text-base">People</CardTitle>
        <CardDescription>
          People appear here after they sign in once. Uploaders can upload documents. Admins can also manage the connection, categories, access and history.
        </CardDescription>
      </CardHeader>
      <Separator />
      <CardContent className="pt-2">
        {error && <p className="text-sm text-destructive py-4">{error.message}</p>}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-xs">Email</TableHead>
              <TableHead className="text-xs">First seen</TableHead>
              <TableHead className="text-xs w-[180px]">Access</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((user) => (
              <TableRow key={user.id} data-testid={`row-user-${user.email}`}>
                <TableCell className="text-sm break-all">
                  {user.email || <span className="text-muted-foreground">No verified email ({user.id})</span>}
                  {user.id === currentUser?.id && <Badge variant="secondary" className="ml-2 text-[10px]">You</Badge>}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">{new Date(user.createdAt).toLocaleDateString()}</TableCell>
                <TableCell>
                  <Select
                    value={user.role ?? "none"}
                    disabled={setRole.isPending}
                    onValueChange={(v) => setRole.mutate({ id: user.id, role: v === "none" ? null : (v as UserRole) })}
                  >
                    <SelectTrigger className="h-8 text-sm" aria-label={`Access for ${user.email || user.id}`} data-testid={`select-role-${user.email}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No access</SelectItem>
                      <SelectItem value="uploader">Uploader</SelectItem>
                      <SelectItem value="admin">Admin</SelectItem>
                    </SelectContent>
                  </Select>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
