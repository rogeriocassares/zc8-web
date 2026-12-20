import { t } from "@/i18n";

// How long ago, short ("5 min ago").
export const fmtAgo = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("sre.ago.s", { n: s });
  if (s < 3600) return t("sre.ago.m", { n: Math.round(s / 60) });
  if (s < 86_400) return t("sre.ago.h", { n: Math.round(s / 3600) });
  return t("sre.ago.d", { n: Math.round(s / 86_400) });
};
