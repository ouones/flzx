import { Cloud, Server } from "lucide-react";

export type GlobeNodeKind = "server" | "external";

export function GlobeNodeIcon({
  kind,
  size = 12,
  strokeWidth = 2.25,
  className,
}: {
  kind: GlobeNodeKind;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const Icon = kind === "server" ? Server : Cloud;

  return (
    <Icon
      aria-hidden="true"
      className={className}
      focusable="false"
      size={size}
      strokeWidth={strokeWidth}
    />
  );
}
