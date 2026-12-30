import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useCurrentUser } from "@/hooks/use-current-user";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { AppSettings } from "@shared/schema";

export function SecurityCard() {
  const { toast } = useToast();
  const { data: currentUser } = useCurrentUser();
  const { data, error } = useQuery<AppSettings>({ queryKey: ["/api/settings"] });

  const save = useMutation({
    mutationFn: async (settings: AppSettings) => (await apiRequest("PUT", "/api/settings", settings)).json(),
    onSuccess: (result) => {
      queryClient.setQueryData(["/api/settings"], result);
      queryClient.invalidateQueries({ queryKey: ["/api/me"] });
      queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
      toast({ title: "Sign-in setting saved" });
    },
    onError: (e) => toast({ title: "Setting not saved", description: e.message, variant: "destructive" }),
  });

  // Turning it on from a session without a second step would lock that admin out.
  const cannotTurnOn = !data?.requireMfa && !currentUser?.secondFactorVerified;

  const change = (requireMfa: boolean) => {
    if (!requireMfa && !window.confirm("Stop requiring two-step verification? Everyone with access will be able to sign in without it.")) return;
    save.mutate({ requireMfa });
  };

  return (
    <Card className="border border-card-border max-w-3xl mx-auto mt-4">
      <CardHeader>
        <CardTitle className="text-base">Sign-in security</CardTitle>
        <CardDescription>
          Applies to everyone using this copy of the app. Preview and the published app are set separately.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-3">
          <Switch
            id="require-mfa"
            checked={data?.requireMfa ?? false}
            disabled={!data || save.isPending || cannotTurnOn}
            onCheckedChange={change}
            data-testid="switch-require-mfa"
          />
          <Label htmlFor="require-mfa">Require two-step verification</Label>
        </div>
        {data && cannotTurnOn && (
          <p className="text-xs text-muted-foreground">
            To turn this on, first add two-step verification in your account settings, then sign out and sign in again.
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error.message}</p>}
      </CardContent>
    </Card>
  );
}
