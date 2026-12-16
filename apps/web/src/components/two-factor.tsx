import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { authClient, useSession } from "@/lib/auth-client";
import { meContextQuery } from "@/lib/me-context";
import { onAdminVerify, adminVerified } from "@/lib/admin-verify";
import { QrCode } from "@/components/QrCode";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

// D122: two-factor authentication (Better Auth twoFactor: an authenticator app + backup codes). Anyone may turn it on;
// a platform admin needs it, and a code from the last 12 h (15 min for the most dangerous actions) to act as one.

const field = "rounded border bg-background px-3 py-2 text-sm";

function Modal({ title, onClose, children }: { title: string; onClose?: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg border bg-background p-5 shadow-lg">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <ShieldCheck className="size-4" /> {title}
          </h2>
          {onClose && (
            <button type="button" onClick={onClose} className="rounded px-2 text-muted-foreground hover:bg-muted" aria-label={t("common.close")}>
              ×
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

// A code from the authenticator app (or a backup code). At sign-in (after the password) or on a signed-in session.
export function TwoFactorCode({ onDone, atSignIn = false }: { onDone: (data: unknown) => void; atSignIn?: boolean }) {
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const [trust, setTrust] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const r = backup
      ? await authClient.twoFactor.verifyBackupCode({ code: code.trim(), trustDevice: atSignIn && trust })
      : await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, ""), trustDevice: atSignIn && trust });
    setPending(false);
    if (r.error) return setError(r.error.code === "ACCOUNT_TEMPORARILY_LOCKED" ? t("twoFactor.locked") : (r.error.message ?? t("twoFactor.wrongCode")));
    onDone(r.data);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{backup ? t("twoFactor.backupHelp") : t("twoFactor.codeHelp")}</p>
      <input
        autoFocus
        className={`${field} tracking-widest`}
        inputMode={backup ? "text" : "numeric"}
        autoComplete="one-time-code"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        placeholder={backup ? "xxxxx-xxxxx" : "123456"}
        aria-label={backup ? t("twoFactor.backupCode") : t("twoFactor.code")}
      />
      {atSignIn && (
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} /> {t("twoFactor.trustDevice")}
        </label>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={pending || !code.trim()}>
        {pending ? t("twoFactor.checking") : t("twoFactor.confirm")}
      </Button>
      <button type="button" className="text-left text-xs text-muted-foreground underline" onClick={() => (setBackup(!backup), setCode(""), setError(null))}>
        {backup ? t("twoFactor.useApp") : t("twoFactor.useBackup")}
      </button>
    </form>
  );
}

// Turn it on: (password) -> QR + backup codes -> the first code confirms it (and proves it for this session).
export function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ uri: string; codes: string[] } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function start(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const r = await authClient.twoFactor.enable({ ...(password ? { password } : {}) } as { password: string });
    setPending(false);
    if (r.error || !r.data) return setError(r.error?.message ?? t("common.failed"));
    const d = r.data as { totpURI?: string; backupCodes?: string[] };
    setSetup({ uri: d.totpURI ?? "", codes: d.backupCodes ?? [] });
  }
  if (!setup)
    return (
      <form onSubmit={start} className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">{t("twoFactor.setupHelp")}</p>
        <label className="flex flex-col gap-1 text-sm">
          {t("auth.password")}
          <input type="password" autoComplete="current-password" className={field} value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="text-xs text-muted-foreground">{t("twoFactor.passwordHelp")}</span>
        </label>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={pending}>
          {t("twoFactor.start")}
        </Button>
      </form>
    );
  const secret = (() => {
    try {
      return new URL(setup.uri).searchParams.get("secret") ?? "";
    } catch {
      return "";
    }
  })();
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t("twoFactor.scan")}</p>
      <QrCode value={setup.uri} className="mx-auto size-44" title={t("twoFactor.qr")} />
      <p className="break-all text-center font-mono text-xs text-muted-foreground">{secret}</p>
      <div className="rounded border bg-muted/40 p-3">
        <p className="mb-2 text-sm font-medium">{t("twoFactor.backupTitle")}</p>
        <p className="mb-2 text-xs text-muted-foreground">{t("twoFactor.backupKeep")}</p>
        <div className="grid grid-cols-2 gap-1 font-mono text-xs">
          {setup.codes.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <button type="button" className="mt-2 text-xs underline" onClick={() => void navigator.clipboard?.writeText(setup.codes.join("\n"))}>
          {t("twoFactor.copyCodes")}
        </button>
      </div>
      <TwoFactorCode onDone={onDone} />
    </div>
  );
}

// The account's two-factor settings (header button): on/off for anyone.
export function AccountSecurity() {
  const { data: session, refetch } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!session) return null;
  const on = (session.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled === true;
  const done = () => {
    void refetch();
    void qc.invalidateQueries({ queryKey: meContextQuery.queryKey });
    setOpen(false);
  };
  async function turnOff(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const r = await authClient.twoFactor.disable({ ...(password ? { password } : {}) } as { password: string });
    if (r.error) return setError(r.error.message ?? t("common.failed"));
    setPassword("");
    done();
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-muted" title={t("twoFactor.title")} aria-label={t("twoFactor.title")}>
        <ShieldCheck className={`size-4 ${on ? "text-emerald-600" : ""}`} />
      </button>
      {open && (
        <Modal title={t("twoFactor.title")} onClose={() => setOpen(false)}>
          {on ? (
            <form onSubmit={turnOff} className="flex flex-col gap-3">
              <p className="text-sm">{t("twoFactor.isOn")}</p>
              <label className="flex flex-col gap-1 text-sm">
                {t("auth.password")}
                <input type="password" autoComplete="current-password" className={field} value={password} onChange={(e) => setPassword(e.target.value)} />
                <span className="text-xs text-muted-foreground">{t("twoFactor.passwordHelp")}</span>
              </label>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <Button type="submit" variant="outline">
                {t("twoFactor.turnOff")}
              </Button>
            </form>
          ) : (
            <TwoFactorSetup onDone={done} />
          )}
        </Modal>
      )}
    </>
  );
}

// What the platform console shows a platform admin who must set 2FA up or confirm a code first.
export function AdminGate({ pending }: { pending: "enroll" | "verify" }) {
  const qc = useQueryClient();
  const { refetch } = useSession();
  const done = () => {
    adminVerified();
    void refetch();
    void qc.invalidateQueries();
  };
  return (
    <div className="mx-auto mt-10 w-full max-w-md rounded-lg border p-5">
      <h2 className="mb-2 flex items-center gap-2 text-base font-semibold">
        <ShieldCheck className="size-4" /> {pending === "enroll" ? t("twoFactor.adminEnrollTitle") : t("twoFactor.adminVerifyTitle")}
      </h2>
      <p className="mb-4 text-sm text-muted-foreground">{pending === "enroll" ? t("twoFactor.adminEnrollHelp") : t("twoFactor.adminVerifyHelp")}</p>
      {pending === "enroll" ? <TwoFactorSetup onDone={done} /> : <TwoFactorCode onDone={done} />}
    </div>
  );
}

// Mounted once (AppShell): an admin action the API refused for an old code asks for one here, then goes on.
export function AdminVerifyPrompt() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: me } = useQuery(meContextQuery);
  useEffect(() => onAdminVerify(() => setOpen(true)), []);
  if (!open) return null;
  return (
    <Modal
      title={t("twoFactor.adminVerifyTitle")}
      onClose={() => {
        adminVerified(false);
        setOpen(false);
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">{me?.user.adminPending === "enroll" ? t("twoFactor.adminEnrollHelp") : t("twoFactor.freshHelp")}</p>
      <TwoFactorCode
        onDone={() => {
          adminVerified(true);
          setOpen(false);
          void qc.invalidateQueries({ queryKey: meContextQuery.queryKey });
        }}
      />
    </Modal>
  );
}
