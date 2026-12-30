import { useClerk } from "@clerk/react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/use-current-user";

export function SignOutButton({ showLabel = false }: { showLabel?: boolean }) {
  const { signOut } = useClerk();
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  return (
    <Button
      variant="ghost"
      size="sm"
      className="gap-2"
      onClick={() => signOut({ redirectUrl: base || "/" })}
      aria-label="Sign out"
      data-testid="button-sign-out"
    >
      <LogOut className="w-4 h-4" />
      {showLabel && "Sign out"}
    </Button>
  );
}

export function UserMenu() {
  const { data: user } = useCurrentUser();
  return (
    <div className="flex items-center gap-1">
      <span className="text-xs text-muted-foreground hidden md:inline max-w-[200px] truncate" data-testid="text-current-user">
        {user?.email}
      </span>
      <SignOutButton />
    </div>
  );
}
