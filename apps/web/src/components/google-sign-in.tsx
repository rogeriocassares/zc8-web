import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { loginOptionsQuery } from "@/lib/login-options";
import { t } from "@/i18n";

// D115: the platform's "Continue with Google" -- any Google account signs in, or creates its zc8 account on the first
// time (it grants nothing: /start lists the person's orgs or requests one). Shown only when the platform's Google client
// is set (/admin › Settings › auth.googleClient*). Back on /login?done=1, which opens the person's org (or /start).
// D123: only /signup creates an account (signupPlan given: requestSignUp, the plan in the OAuth state, new accounts land
// on /start); on /login an unknown Google account comes back with error=signup_disabled.
export function GoogleSignIn({ redirect, onError, signupPlan }: { redirect?: string; onError?: (message: string) => void; signupPlan?: string }) {
  const { data } = useQuery(loginOptionsQuery);
  const [pending, setPending] = useState(false);
  if (!data?.google) return null;
  const go = async () => {
    setPending(true);
    const back = new URL("/login", window.location.origin);
    back.searchParams.set("done", "1");
    if (redirect) back.searchParams.set("redirect", redirect);
    const signUp = signupPlan
      ? {
          requestSignUp: true,
          additionalData: { plan: signupPlan },
          newUserCallbackURL: new URL("/start", window.location.origin).toString(),
          errorCallbackURL: new URL(`/signup?plan=${encodeURIComponent(signupPlan)}`, window.location.origin).toString(),
        }
      : { errorCallbackURL: new URL("/login", window.location.origin).toString() };
    const { error } = await authClient.signIn.social({ provider: "google", callbackURL: back.toString(), ...signUp });
    if (error) {
      setPending(false);
      onError?.(error.message ?? t("auth.signInFailed"));
    }
  };
  return (
    <Button type="button" variant="outline" disabled={pending} onClick={() => void go()} className="gap-2">
      <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
        <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
      </svg>
      {t("auth.continueGoogle")}
    </Button>
  );
}
