// Company info for cover letters (DESIGN.md D25): pasted text or a page the Worker fetches.
// Always third-party data: shown to the model inside <company_info> as untrusted.

export const COMPANY_INFO_MAX = 6000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

/** Readable text from an HTML page: drops scripts, styles, nav/footer chrome and tags; keeps paragraphs. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(p|div|section|article|li|h[1-6]|br|tr|ul|ol|main)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? (/^#\d+$/.test(e) ? String.fromCharCode(+e.slice(1)) : m));
  s = s
    .split("\n")
    .map((l) => l.replace(/[ \t\r\f\v]+/g, " ").trim())
    .filter((l) => l.split(" ").length >= 4) // skip menu items and buttons
    .join("\n");
  return s.slice(0, COMPANY_INFO_MAX);
}

export function cleanCompanyUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

export async function fetchCompanyInfo(url: URL, fetcher: typeof fetch = fetch): Promise<string> {
  const res = await fetcher(url.toString(), {
    headers: { "user-agent": "Mozilla/5.0 (compatible; resume-tailor/0.1)", accept: "text/html,text/plain" },
    redirect: "follow",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`fetch failed: HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  const body = (await res.text()).slice(0, 500_000);
  const text = type.includes("html") ? htmlToText(body) : body.slice(0, COMPANY_INFO_MAX);
  if (text.length < 80) throw new Error("page had almost no readable text; paste it instead");
  return text;
}
