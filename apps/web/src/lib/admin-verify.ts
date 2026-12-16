// D122: a platform-admin request the API refused with ADMIN_VERIFY_REQUIRED (its code is too old) waits here while
// AdminVerifyPrompt (components/two-factor.tsx) asks for a code, then apiFetch sends it again -- once.
type Listener = () => void;
let listener: Listener | null = null;
let waiting: ((ok: boolean) => void)[] = [];

export function onAdminVerify(fn: Listener) {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

// Resolves true once a code was confirmed, false if the person closed the prompt (or nothing can ask).
export function askAdminVerify(): Promise<boolean> {
  if (!listener) return Promise.resolve(false);
  const p = new Promise<boolean>((resolve) => waiting.push(resolve));
  if (waiting.length === 1) listener();
  return p;
}

export function adminVerified(ok = true) {
  const w = waiting;
  waiting = [];
  for (const r of w) r(ok);
}
