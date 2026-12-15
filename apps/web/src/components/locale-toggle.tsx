import { Check, Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { LOCALES, locale, setLocale, t } from "@/i18n";

// UI language (src/i18n): shows the current one (EN, PT-BR); picking one stores it in this browser and reloads.
// Without a choice the browser's language decides (i18n/index.ts detect).
export function LocaleToggle() {
  const current = LOCALES.find((l) => l.code === locale)!;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="sm" title={t("common.language")} aria-label={`${t("common.language")}: ${current.label}`}>
            <Languages />
            <span className="text-xs font-semibold uppercase">{current.short}</span>
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {LOCALES.map((l) => (
          <DropdownMenuItem key={l.code} data-active={locale === l.code} onClick={() => l.code !== locale && setLocale(l.code)}>
            <Check className={locale === l.code ? "opacity-100" : "opacity-0"} />
            {l.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The same switcher for pages without the header (sign-in, sign-up, setup, invitations): top right corner.
export function CornerLocaleToggle() {
  return (
    <div className="fixed right-3 top-3 z-10">
      <LocaleToggle />
    </div>
  );
}
