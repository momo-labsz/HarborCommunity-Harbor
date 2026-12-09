const REDACTED = "[REDACTED]";

// The app's own bundle origins carry no user data; keeping them keeps stack frames readable.
const APP_ORIGIN =
  /^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)$/i;
const NETWORK_URL = /\b(?:https?|ftp|rtsp|rtmp|smb|wss?|tauri):\/\/[^\s"'<>()]+/gi;
const FRAME_SUFFIX = /:\d+(?::\d+)?$/;

type Rule = [RegExp, string | ((match: string, ...groups: string[]) => string)];

// Port of log_privacy.rs `scrub` (Rust vectors in tests/backend-privacy.test.ts); long tokens need a digit so frame names survive.
const RULES: Rule[] = [
  [
    /\b(GET|POST|HEAD|PUT|PATCH|DELETE|OPTIONS)\s+\S+(\s+HTTP\/\d(?:\.\d)?)/gi,
    (_m, verb, version) => `${verb} ${REDACTED}${version}`,
  ],
  [
    /\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api-key|location|referer|path)\s*:\s*[^\r\n]*/gim,
    (m, name) => `${name}: ${/: bearer /i.test(m) ? "Bearer " : ""}${REDACTED}`,
  ],
  [/\b(?:Added|Replaced) cookie[^\r\n]*/gim, `cookie ${REDACTED}`],
  [/bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, `Bearer ${REDACTED}`],
  [
    /(authorization"?\s*[:=]\s*"?)(bearer\s+|basic\s+)?([^"'\s,;&})]+)/gi,
    (_m, head, scheme) => `${head}${scheme ?? ""}${REDACTED}`,
  ],
  [
    /(harbor\.(?:theme-session|session\.token|auth(?:\.[A-Za-z0-9_.-]+)?))("?\s*[:=]\s*"?)([^"'\s,;&})]+)/gi,
    (_m, key, sep) => `${key}${sep}${REDACTED}`,
  ],
  [
    /(auth[_-]?key|api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?token|client[_-]?secret|secret|token|password|passwd|pwd)("?\s*[:=]\s*"?)([^"'\s,;&})]+)/gi,
    (_m, key, sep) => `${key}${sep}${REDACTED}`,
  ],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi, "<email>"],
  [/([A-Za-z]:[\\/]+Users[\\/]+|\/Users\/|\/home\/)([^\\/\s"']+)/gi, (_m, root) => `${root}<user>`],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>"],
  [/(\/)([A-Za-z0-9_+=-]{12,})/g, `$1${REDACTED}`],
  [
    /[A-Za-z0-9_-]{20,}/g,
    (value, offset, whole) => {
      const isRange =
        String(whole).slice(0, Number(offset)).toLowerCase().endsWith("content-range: bytes ") &&
        /^\d+-\d+$/.test(value);
      return isRange || !/\d/.test(value) ? value : REDACTED;
    },
  ],
  [/[A-Za-z0-9+/]{32,}={0,2}/g, REDACTED],
];

function scrubUrl(raw: string): string {
  const frame = FRAME_SUFFIX.exec(raw)?.[0] ?? "";
  const url = frame ? raw.slice(0, -frame.length) : raw;
  try {
    const parsed = new URL(url);
    if (
      APP_ORIGIN.test(parsed.origin) ||
      (parsed.protocol === "tauri:" && parsed.host === "localhost")
    )
      return raw;
    if (!parsed.host) return REDACTED;
    return `${parsed.protocol}//${parsed.host}/${REDACTED}`;
  } catch {
    return REDACTED;
  }
}

function keepAppUrls(text: string): { text: string; kept: string[] } {
  const kept: string[] = [];
  const out = text.replace(NETWORK_URL, (raw) => {
    const scrubbed = scrubUrl(raw);
    if (scrubbed !== raw) return scrubbed;
    kept.push(raw);
    return `\uE000${kept.length - 1}\uE001`;
  });
  return { text: out, kept };
}

export function scrubText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 8) out = out.split(secret).join(REDACTED);
  }
  const { text: masked, kept } = keepAppUrls(out);
  out = masked;
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, replacement as (substring: string, ...args: string[]) => string);
  }
  return out.replace(/\uE000(\d+)\uE001/g, (_m, index) => kept[Number(index)] ?? REDACTED);
}
