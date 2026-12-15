import { API_URL } from "@/lib/host";

// D115: the platform-wide sign-in methods (GET /api/public/login): whether "Continue with Google" is on, and the redirect
// URI to register at Google (shown in /admin › Settings).
// D120, at a site: `central` = sign-in through the managing platform (its name for the button).
export type LoginOptions = { google: boolean; googleRedirectUri: string; signup?: "open" | "domains" | "closed"; central?: { name: string } | null };
export const loginOptionsQuery = {
  queryKey: ["public", "login-options"],
  queryFn: async (): Promise<LoginOptions> => {
    const r = await fetch(`${API_URL}/api/public/login`);
    return r.ok ? ((await r.json()) as LoginOptions) : { google: false, googleRedirectUri: "" };
  },
  staleTime: 5 * 60_000,
};
