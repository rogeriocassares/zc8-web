import { queryOptions } from "@tanstack/react-query";
import { API_URL, apiFetch } from "./api";
import { t } from "@/i18n";

// Self-service organization requests (apps/api/src/routes/org-requests.ts; DECISIONS.md D16).

export const SEGMENTS = [
  ["university", t("orgRequests.segment.university")],
  ["school", t("orgRequests.segment.school")],
  ["city", t("orgRequests.segment.city")],
  ["government", t("orgRequests.segment.government")],
  ["company", t("orgRequests.segment.company")],
  ["agro", t("orgRequests.segment.agro")],
  ["other", t("orgRequests.segment.other")],
] as const;
export type Segment = (typeof SEGMENTS)[number][0];
export const segmentLabel = (s: string) => SEGMENTS.find(([k]) => k === s)?.[1] ?? s;

export type OrgRequestStatus = "pending" | "approved" | "rejected" | "cancelled";
export type MyOrgRequest = {
  id: string;
  name: string;
  slug: string;
  segment: Segment;
  message: string | null;
  plan: string | null; // D123: the plan asked for
  domain?: string | null; // D124: the email domain an Education / Enterprise request claims
  status: OrgRequestStatus;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  orgSlug: string | null;
};
export type PlatformOrgRequest = Omit<MyOrgRequest, "orgSlug"> & {
  requester: { id: string; name: string; email: string; emailVerified: boolean };
};

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `${res.status}`);
  return body as T;
}

export const myOrgRequestsQuery = queryOptions({
  queryKey: ["org-requests", "mine"],
  queryFn: async () => json<{ emailVerified: boolean; requests: MyOrgRequest[] }>(await apiFetch(`${API_URL}/api/org-requests/mine`)),
});

export const platformOrgRequestsQuery = (status: OrgRequestStatus | "all") =>
  queryOptions({
    queryKey: ["org-requests", "platform", status],
    queryFn: async () => json<PlatformOrgRequest[]>(await apiFetch(`${API_URL}/api/platform/org-requests?status=${status}`)),
  });

export async function checkSlug(slug: string) {
  return json<{ slug: string; available: boolean; reason: string | null }>(
    await apiFetch(`${API_URL}/api/org-requests/slug/${encodeURIComponent(slug)}`),
  );
}

export async function createOrgRequest(body: { name: string; slug?: string; segment: Segment; message?: string; plan?: string }) {
  return json<{ id: string; slug: string }>(
    await apiFetch(`${API_URL}/api/org-requests`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  );
}

export async function cancelOrgRequest(id: string) {
  return json<{ ok: true }>(await apiFetch(`${API_URL}/api/org-requests/${id}`, { method: "DELETE" }));
}

// D123: sign-up by plan (apps/api/src/login/onboarding.ts)
export type PlanKind = "free" | "checkout" | "request";
export type PublicPlan = { code: string; name: string; kind: PlanKind; priceMonthlyCents: number | null; maxDevices: number; maxMembers: number; maxTeams: number; sso: boolean; whiteLabel: boolean };
export const publicPlansQuery = queryOptions({
  queryKey: ["public-plans"],
  queryFn: async () => json<{ plans: PublicPlan[] }>(await fetch(`${API_URL}/api/public/plans`)),
  staleTime: 5 * 60_000,
});
export const onboardingQuery = queryOptions({
  queryKey: ["me", "onboarding"],
  queryFn: async () => json<{ plan: PublicPlan | null; canCreateWorkspace: boolean; domainOrg: { name: string; slug: string; verified: boolean } | null }>(await apiFetch(`${API_URL}/api/me/onboarding`)),
});
const send = async <T,>(method: string, path: string, body?: unknown) =>
  json<T>(await apiFetch(`${API_URL}${path}`, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }));
export const createMyWorkspace = () => send<{ id: string; slug: string }>("POST", "/api/me/workspace");
export const createCheckoutOrg = (body: { name: string; slug?: string }) => send<{ id: string; slug: string; plan: string }>("POST", "/api/me/onboarding/org", body);
export const dismissOnboarding = () => send<{ ok: true }>("DELETE", "/api/me/onboarding");
