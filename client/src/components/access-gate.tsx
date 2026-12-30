import { useClerk } from "@clerk/react";
import { Loader2, Lock, ShieldCheck } from "lucide-react";
import { Redirect } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SignOutButton } from "@/components/user-menu";
import { useCurrentUser } from "@/hooks/use-current-user";

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4">{children}</div>;
}

/** The server refuses these sessions; this explains why and opens Clerk's own security settings. */
function SecondFactorRequired({ email }: { email: string | null }) {
  const { openUserProfile } = useClerk();
  return (
    <Centered>
      <Card className="max-w-md w-full border border-card-border">
        <CardContent className="pt-8 pb-6 text-center space-y-3">
          <ShieldCheck className="w-8 h-8 mx-auto text-muted-foreground" />
          <h1 className="text-lg font-semibold" data-testid="text-mfa-required">Two-step verification required</h1>
          <p className="text-sm text-muted-foreground">
            You are signed in{email ? ` as ${email}` : ""} without a second step. Add two-step verification under
            Security in your account settings if you have not already, then sign out and sign in again.
          </p>
          <p className="text-xs text-muted-foreground">
            If there is no option to add it, ask the person who manages this app to turn on multi-factor authentication.
          </p>
          <div className="flex justify-center gap-2 pt-2">
            <Button size="sm" onClick={() => openUserProfile()} data-testid="button-open-security">
              Account settings
            </Button>
            <SignOutButton showLabel />
          </div>
        </CardContent>
      </Card>
    </Centered>
  );
}

export function AccessGate({ adminOnly, children }: { adminOnly?: boolean; children: React.ReactNode }) {
  const { data: user, error, refetch, isFetching } = useCurrentUser();

  if (!user) {
    return (
      <Centered>
        {error ? (
          <div className="text-center space-y-3">
            <p className="text-sm text-destructive">{error.message}</p>
            <Button variant="outline" onClick={() => refetch()}>Try again</Button>
            <div><SignOutButton showLabel /></div>
          </div>
        ) : (
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        )}
      </Centered>
    );
  }

  if (user.mfaRequired && !user.secondFactorVerified) return <SecondFactorRequired email={user.email} />;

  if (!user.role) {
    return (
      <Centered>
        <Card className="max-w-md w-full border border-card-border">
          <CardContent className="pt-8 pb-6 text-center space-y-3">
            <Lock className="w-8 h-8 mx-auto text-muted-foreground" />
            <h1 className="text-lg font-semibold" data-testid="text-access-pending">Access pending</h1>
            <p className="text-sm text-muted-foreground">
              You are signed in{user.email ? ` as ${user.email}` : ""}, but an administrator has not given you access yet.
            </p>
            <div className="flex justify-center gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching} data-testid="button-check-access">
                Check again
              </Button>
              <SignOutButton showLabel />
            </div>
          </CardContent>
        </Card>
      </Centered>
    );
  }

  if (adminOnly && user.role !== "admin") return <Redirect to="/" />;
  return <>{children}</>;
}
