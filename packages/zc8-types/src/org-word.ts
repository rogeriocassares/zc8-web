// D124 step 5: what a tenant is called. Free and Pro are a *workspace* (pt-BR "espaço"); Education and Enterprise (and a
// licensed install) an *organization*. The UI's strings say "organization"; inside a workspace's pages the web rewrites
// them with asWorkspace (apps/web/src/i18n t()), keeping articles and contractions in agreement in Portuguese
// ("a organização" -> "o espaço", "da sua organização" -> "do seu espaço").
export type OrgKind = "workspace" | "organization";

// Plans that make an organization; every other plan is a workspace.
export const ORGANIZATION_PLANS: readonly string[] = ["education", "enterprise", "licensed", "unlimited"];
export const orgKindOf = (planCode: string | null | undefined): OrgKind => (ORGANIZATION_PLANS.includes(planCode ?? "") ? "organization" : "workspace");

type Rule = [RegExp, string];
const word = (s: string) => new RegExp(`(?<![\\p{L}])${s}(?![\\p{L}])`, "giu");

// Longest phrases first: a determiner + noun pair is rewritten together.
const PT: Rule[] = [
  ["toda a organização", "todo o espaço"],
  ["da organização inteira", "do espaço inteiro"],
  ["na organização inteira", "no espaço inteiro"],
  ["à organização inteira", "ao espaço inteiro"],
  ["a organização inteira", "o espaço inteiro"],
  ["todas as organizações", "todos os espaços"],
  ["das suas organizações", "dos seus espaços"],
  ["nas suas organizações", "nos seus espaços"],
  ["as suas organizações", "os seus espaços"],
  ["da sua organização", "do seu espaço"],
  ["na sua organização", "no seu espaço"],
  ["à sua organização", "ao seu espaço"],
  ["pela sua organização", "pelo seu espaço"],
  ["a sua organização", "o seu espaço"],
  ["da própria organização", "do próprio espaço"],
  ["na própria organização", "no próprio espaço"],
  ["a própria organização", "o próprio espaço"],
  ["da organização", "do espaço"],
  ["na organização", "no espaço"],
  ["à organização", "ao espaço"],
  ["pela organização", "pelo espaço"],
  ["desta organização", "deste espaço"],
  ["nesta organização", "neste espaço"],
  ["dessa organização", "desse espaço"],
  ["nessa organização", "nesse espaço"],
  ["numa organização", "num espaço"],
  ["duma organização", "dum espaço"],
  ["uma organização", "um espaço"],
  ["esta organização", "este espaço"],
  ["essa organização", "esse espaço"],
  ["sua organização", "seu espaço"],
  ["nossa organização", "nosso espaço"],
  ["outra organização", "outro espaço"],
  ["própria organização", "próprio espaço"],
  ["a organização", "o espaço"],
  ["organização inteira", "espaço inteiro"],
  ["organização", "espaço"],
  ["das organizações", "dos espaços"],
  ["nas organizações", "nos espaços"],
  ["às organizações", "aos espaços"],
  ["pelas organizações", "pelos espaços"],
  ["suas organizações", "seus espaços"],
  ["outras organizações", "outros espaços"],
  ["as organizações", "os espaços"],
  ["organizações", "espaços"],
].map(([a, b]) => [word(a!), b!]);

const EN: Rule[] = [
  ["an organization", "a workspace"],
  ["organizations", "workspaces"],
  ["organization", "workspace"],
].map(([a, b]) => [word(a!), b!]);

// Keep the first letter's case of what was replaced ("A organização" -> "O espaço", "Organization" -> "Workspace").
const keepCase = (found: string, repl: string) => (found[0] && found[0] === found[0].toUpperCase() && found[0] !== found[0].toLowerCase() ? repl[0]!.toUpperCase() + repl.slice(1) : repl);

export function asWorkspace(text: string, lang: string): string {
  const rules = lang.toLowerCase().startsWith("pt") ? PT : EN;
  let out = text;
  for (const [re, repl] of rules) out = out.replace(re, (found) => keepCase(found, repl));
  return out;
}
