import type { CountrySource } from "@/lib/regions";

import {
  countryDisplayName,
  normalizeCountryCode,
  REGION_NAMES,
} from "@/lib/regions";

const flagModules = import.meta.glob("../assets/flags/*.svg", {
  eager: true,
  import: "default",
  query: "?url",
}) as Record<string, string>;

const flagUrls: Record<string, string> = {};

for (const [path, url] of Object.entries(flagModules)) {
  const match = /\/([a-z]{2})\.svg$/.exec(path);

  if (match) flagUrls[match[1].toUpperCase()] = url;
}

export function countryFlagUrl(code?: string | null): string | undefined {
  const normalized = normalizeCountryCode(code);
  const key = normalized || (code || "").trim().toUpperCase();

  return key ? flagUrls[key] : undefined;
}

/** Local flag-icons SVG with an accessible region name. */
export function CountryFlag({
  code,
  className = "",
}: {
  code?: string | null;
  className?: string;
}) {
  const normalized = normalizeCountryCode(code);
  const url = countryFlagUrl(normalized);

  if (!normalized || !url) return null;

  const name = REGION_NAMES[normalized];

  return (
    <span
      aria-label={name}
      className={`inline-flex shrink-0 overflow-hidden rounded-[2px] align-[-2px] ring-1 ring-black/10 dark:ring-white/15 ${className}`}
      role="img"
      title={name}
    >
      <img
        alt=""
        className="block h-3.5 w-5 object-cover"
        draggable={false}
        loading="lazy"
        src={url}
      />
    </span>
  );
}

/** Flag plus Chinese region name, or 内网 / 未知地区 when unresolved. */
export function CountryBadge({
  code,
  source,
  showName = true,
  className = "",
}: {
  code?: string | null;
  source?: CountrySource | null;
  showName?: boolean;
  className?: string;
}) {
  const normalized = normalizeCountryCode(code);
  const label = countryDisplayName(normalized, source);

  return (
    <span
      className={`inline-flex min-w-0 items-center gap-1 align-middle ${className}`}
    >
      {normalized && <CountryFlag code={normalized} />}
      {showName && <span className="truncate">{label}</span>}
    </span>
  );
}

export function GeoAttribution({ className = "" }: { className?: string }) {
  return (
    <p
      data-geo-attribution
      className={`mt-6 text-center text-xs text-muted-data ${className}`}
    >
      IP 归属地数据来自{" "}
      <a
        className="underline decoration-dotted underline-offset-2 hover:text-foreground"
        href="https://db-ip.com"
        rel="noreferrer noopener"
        target="_blank"
      >
        DB-IP
      </a>
      （CC BY 4.0）
    </p>
  );
}
