/**
 * Terms that identify the brand in free text: the name and aliases (with and without spaces), the domain, and the
 * domain's main label.
 */
export function brandTerms(brand: string, domain: string, aliases: string[] = []): string[] {
  const host = hostOf(domain);
  const label = host.split(".")[0];
  const names = [brand, ...aliases].map((n) => n.trim().toLowerCase()).filter(Boolean);
  const terms = new Set([...names, ...names.map((n) => n.replace(/\s+/g, "")), host]);
  // Short labels ("ab", "go") match too much unrelated text.
  if (label.length >= 4) terms.add(label);
  return [...terms].filter(Boolean);
}

/** Case-insensitive match of any term, not inside a longer word. */
export function mentionsBrand(text: string, terms: string[]): boolean {
  const lower = text.toLowerCase();
  return terms.some((term) => {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(lower);
  });
}

/** Lowercase hostname without "www.", from a URL or bare domain. Returns "" if unparseable. */
export function hostOf(urlOrDomain: string): string {
  const raw = urlOrDomain.trim();
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** True when the URL is on the domain or one of its subdomains. */
export function isOnDomain(url: string, domain: string): boolean {
  const host = hostOf(url);
  const target = hostOf(domain);
  return !!host && !!target && (host === target || host.endsWith(`.${target}`));
}
