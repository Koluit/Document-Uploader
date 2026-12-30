import { useQuery } from "@tanstack/react-query";
import type { SessionUser } from "@shared/schema";

export function useCurrentUser() {
  return useQuery<SessionUser>({ queryKey: ["/api/me"], refetchOnWindowFocus: true });
}
