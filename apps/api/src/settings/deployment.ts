// D120: an on-premises install under licence (setting deployment.licensed = true): every feature on, no checkout, no
// plan limits (src/billing/limits.ts), sign-up closed unless auth.signup says otherwise (src/login/signup.ts).
import { setting } from "./store";

export const licensed = () => (setting("deployment.licensed") ?? "").trim().toLowerCase() === "true";
