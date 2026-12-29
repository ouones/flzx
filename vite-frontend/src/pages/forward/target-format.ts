/**
 * Strict forwarding target parsing and validation.
 * Targets must be IPv4:port or [IPv6]:port with port 1-65535.
 * Domains, unbracketed IPv6 and invalid ports are rejected.
 */

export interface ParsedForwardTarget {
  host: string;
  port: number;
  normalized: string;
}

const parseIPv4 = (text: string): string | null => {
  const octets = text.split(".");

  if (octets.length !== 4) return null;
  const values: number[] = [];

  for (const octet of octets) {
    if (!/^\d{1,3}$/.test(octet)) return null;
    if (octet.length > 1 && octet.startsWith("0")) return null;
    const value = Number(octet);

    if (value > 255) return null;
    values.push(value);
  }

  return values.join(".");
};

/** Parse an IPv6 literal into 8 16-bit words. */
const parseIPv6Words = (text: string): number[] | null => {
  if (!text || !/^[\da-f:.]+$/i.test(text) || text.includes("%")) return null;
  if (!text.includes(":")) return null;

  const doubleColons = text.split("::").length - 1;

  if (doubleColons > 1) return null;
  const [leftText, rightText] =
    doubleColons === 1 ? text.split("::") : [text, null];
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const pieces = side.split(":");
    const words: number[] = [];

    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i];

      if (piece === "") return null;
      if (piece.includes(".")) {
        // Dotted IPv4 tail is allowed only as the final piece.
        if (i !== pieces.length - 1) return null;
        const ipv4 = parseIPv4(piece);

        if (!ipv4) return null;
        const octets = ipv4.split(".").map(Number);

        words.push((octets[0] << 8) | octets[1]);
        words.push((octets[2] << 8) | octets[3]);
        continue;
      }
      if (!/^[\da-f]{1,4}$/i.test(piece)) return null;
      words.push(Number.parseInt(piece, 16));
    }

    return words;
  };

  if (rightText === null) {
    const words = parseSide(leftText);

    if (!words || words.length !== 8) return null;

    return words;
  }
  if (leftText.includes(":::") || rightText.includes(":::")) return null;
  const left = parseSide(leftText);
  const right = parseSide(rightText);

  if (!left || !right) return null;
  if (left.length + right.length >= 8) return null;
  const missing = 8 - left.length - right.length;

  return [...left, ...Array<number>(missing).fill(0), ...right];
};

/** Serialize 8 IPv6 words like RFC 5952, matching Go's netip formatting. */
const formatIPv6Words = (words: number[]): string => {
  const hex = words.map((word) => word.toString(16));

  // Find the longest run of zero words (length >= 2), first on ties.
  let bestStart = -1;
  let bestLen = 0;

  for (let i = 0; i < 8; ) {
    if (words[i] !== 0) {
      i += 1;
      continue;
    }
    let j = i;

    while (j < 8 && words[j] === 0) j += 1;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  if (bestLen < 2) {
    return hex.join(":");
  }

  return (
    hex.slice(0, bestStart).join(":") +
    "::" +
    hex.slice(bestStart + bestLen).join(":")
  );
};

const normalizeIPv6 = (text: string): string | null => {
  const words = parseIPv6Words(text);

  if (!words) return null;

  // IPv4-mapped IPv6 (::ffff:a.b.c.d) normalizes to IPv4, matching Go netip.Unmap.
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff
  ) {
    const ipv4 = [
      (words[6] >> 8) & 0xff,
      words[6] & 0xff,
      (words[7] >> 8) & 0xff,
      words[7] & 0xff,
    ].join(".");

    return ipv4;
  }

  return formatIPv6Words(words);
};

export function parseForwardTarget(
  raw: string,
): { ok: true; target: ParsedForwardTarget } | { ok: false; error: string } {
  const trimmed = raw.trim();

  if (!trimmed) {
    return { ok: false, error: "目标地址不能为空" };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      ok: false,
      error: "目标地址格式错误，应为 IPv4:端口 或 [IPv6]:端口",
    };
  }

  let hostPart: string;
  let portPart: string;
  let bracketed = false;

  if (trimmed.startsWith("[")) {
    bracketed = true;
    const end = trimmed.indexOf("]");

    if (end <= 1) {
      return { ok: false, error: "IPv6 方括号格式错误" };
    }
    const rest = trimmed.slice(end + 1);

    if (!rest.startsWith(":")) {
      return { ok: false, error: "缺少端口，应为 [IPv6]:端口" };
    }
    hostPart = trimmed.slice(1, end);
    portPart = rest.slice(1);
  } else {
    if (/[\[\]]/.test(trimmed)) {
      return {
        ok: false,
        error: "方括号格式错误，应为 IPv4:端口 或 [IPv6]:端口",
      };
    }
    const colons = (trimmed.match(/:/g) || []).length;

    if (colons > 1) {
      return {
        ok: false,
        error: "IPv6 目标必须使用方括号，例如 [2001:db8::1]:443",
      };
    }
    if (colons === 0) {
      return { ok: false, error: "缺少端口，应为 IPv4:端口 或 [IPv6]:端口" };
    }
    const idx = trimmed.lastIndexOf(":");

    hostPart = trimmed.slice(0, idx);
    portPart = trimmed.slice(idx + 1);
  }

  if (!portPart) {
    return { ok: false, error: "缺少端口，端口必须为 1-65535" };
  }
  if (!/^\d+$/.test(portPart)) {
    return { ok: false, error: "端口格式错误，端口必须为 1-65535" };
  }
  const port = Number(portPart);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: "端口必须在 1-65535 范围内" };
  }

  if (bracketed) {
    const canonical = normalizeIPv6(hostPart);

    if (!canonical) {
      return { ok: false, error: "方括号中必须为有效的 IPv6 地址" };
    }
    const host = canonical.includes(":") ? canonical : canonical;

    return {
      ok: true,
      target: {
        host,
        port,
        normalized: host.includes(":")
          ? `[${host}]:${port}`
          : `${host}:${port}`,
      },
    };
  }

  const ipv4 = parseIPv4(hostPart);

  if (!ipv4) {
    if (/^[\d.]+$/.test(hostPart)) {
      return { ok: false, error: "无效的 IPv4 地址" };
    }

    return {
      ok: false,
      error: "不是有效的 IPv4 或 IPv6 地址，不支持域名",
    };
  }

  return {
    ok: true,
    target: { host: ipv4, port, normalized: `${ipv4}:${port}` },
  };
}

/** Normalize a bare IPv4 or IPv6 literal (brackets allowed); null when invalid,
 * unspecified (0.0.0.0/::), a domain, or contains a port/zone. */
export function normalizeListenIPLiteral(
  raw: string,
): { ok: true; ip: string } | { ok: false; error: string } {
  const trimmed = raw.trim();

  if (!trimmed) {
    return { ok: false, error: "监听 IP 不能为空" };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: "监听 IP 格式错误" };
  }
  if (/[\[\]]/.test(trimmed)) {
    if (!(trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      return { ok: false, error: "方括号格式错误" };
    }
    const inner = trimmed.slice(1, -1);

    if (inner.includes(":") && !inner.includes(".")) {
      const canonical = normalizeIPv6(inner);

      if (!canonical || !canonical.includes(":")) {
        return { ok: false, error: "方括号中必须为有效的 IPv6 地址" };
      }
      if (canonical === "::") {
        return { ok: false, error: "监听 IP 不能使用未指定地址" };
      }

      return { ok: true, ip: canonical };
    }

    return { ok: false, error: "方括号中必须为有效的 IPv6 地址" };
  }
  if (trimmed.includes(":%")) {
    return { ok: false, error: "监听 IP 不支持区域标识" };
  }
  if (trimmed.includes(":")) {
    if (
      trimmed.includes(".") &&
      trimmed.lastIndexOf(":") > 0 &&
      /^[\d.:a-f]+$/i.test(trimmed)
    ) {
      return { ok: false, error: "监听 IP 不能包含端口" };
    }
    const canonical = normalizeIPv6(trimmed);

    if (!canonical || !canonical.includes(":")) {
      return { ok: false, error: "不是有效的 IPv4 或 IPv6 地址" };
    }
    if (canonical === "::") {
      return { ok: false, error: "监听 IP 不能使用未指定地址" };
    }

    return { ok: true, ip: canonical };
  }
  const ipv4 = parseIPv4(trimmed);

  if (!ipv4) {
    return { ok: false, error: "不是有效的 IPv4 或 IPv6 地址，不支持域名" };
  }
  if (ipv4 === "0.0.0.0") {
    return { ok: false, error: "监听 IP 不能使用未指定地址" };
  }

  return { ok: true, ip: ipv4 };
}

export function normalizeListenIP(raw: string): string | null {
  const result = normalizeListenIPLiteral(raw);

  return result.ok ? result.ip : null;
}

/** Return an error message when the target is invalid, or null when valid. */
export function forwardTargetError(raw: string): string | null {
  const parsed = parseForwardTarget(raw);

  return parsed.ok ? null : parsed.error;
}

export function isForwardTarget(address: string): boolean {
  return parseForwardTarget(address).ok;
}

/** Normalize one target; returns null when invalid. */
export function normalizeForwardTarget(raw: string): string | null {
  const parsed = parseForwardTarget(raw);

  return parsed.ok ? parsed.target.normalized : null;
}

/** Normalize a form multi-line target list to canonical comma-separated form. */
export function normalizeForwardRemoteAddrInput(value: string): string {
  return value
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => normalizeForwardTarget(line) ?? line)
    .join(",");
}

/** Normalize a comma/newline separated target list; null when any target is invalid. */
export function normalizeForwardTargetList(value: string): string | null {
  const lines = value
    .split(/[\r\n,]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return null;
  const normalized: string[] = [];

  for (const line of lines) {
    const next = normalizeForwardTarget(line);

    if (!next) return null;
    normalized.push(next);
  }

  return normalized.join(",");
}
