import type { GeoLocation } from "@/lib/regions";

import { CountryFlag } from "@/components/country";
import {
  addressHost,
  formatInAddress,
  formatRemoteAddress,
  splitAddressEntries,
} from "@/pages/forward/address";

function LocationFlag({
  raw,
  locations,
}: {
  raw?: string;
  locations?: Record<string, GeoLocation>;
}) {
  if (!raw || !locations) return null;

  const location = locations[addressHost(raw)];

  if (location?.countryCode) return <CountryFlag code={location.countryCode} />;

  if (location?.countrySource === "private") {
    return <span className="text-[0.6875rem] text-muted-data">内网</span>;
  }

  if (location?.countrySource === "unknown") {
    return <span className="text-[0.6875rem] text-muted-data">未知地区</span>;
  }

  return null;
}

/** One compact entry/target text with a flag for the first displayed address. */
export function InlineAddress({
  value,
  port,
  mode,
  locations,
  empty = "-",
}: {
  value: string;
  port: number | null;
  mode: "in" | "remote";
  locations?: Record<string, GeoLocation>;
  empty?: string;
}) {
  const display =
    mode === "in"
      ? formatInAddress(value, port ?? 0)
      : formatRemoteAddress(value);

  if (!display) return <>{empty}</>;

  const first = splitAddressEntries(value)[0];

  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 align-middle">
      <LocationFlag locations={locations} raw={first} />
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {display}
      </span>
    </span>
  );
}

/** One configured address with its location flag, for per-target actions. */
export function AddressLine({
  entry,
  port,
  locations,
}: {
  entry: string;
  port: number | null;
  locations?: Record<string, GeoLocation>;
}) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1">
      <LocationFlag locations={locations} raw={entry} />
      <span className="min-w-0 break-all font-mono">
        {formatInAddress(entry, port ?? 0) || entry}
      </span>
    </span>
  );
}

/** Every address on its own line, keeping copy text unchanged. */
export function AddressLines({
  value,
  port,
  locations,
  empty = "-",
}: {
  value: string;
  port: number | null;
  locations?: Record<string, GeoLocation>;
  empty?: string;
}) {
  const entries = splitAddressEntries(value);

  if (entries.length === 0) return <>{empty}</>;

  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      {entries.map((entry, index) => (
        <span
          key={`${entry}-${index}`}
          className="inline-flex items-center gap-1"
        >
          <LocationFlag locations={locations} raw={entry} />
          <span className="font-mono">
            {formatInAddress(entry, port ?? 0) || entry}
          </span>
        </span>
      ))}
    </span>
  );
}
