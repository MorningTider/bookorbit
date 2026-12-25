import type { MetadataCandidate } from "./metadata-fetch";

function key(value: string) {
  return value
    .normalize("NFKC")
    .replace(/[\s《》]/gu, "")
    .toLowerCase();
}

export function fanqieTitleParts(query: string) {
  const title = query.trim().slice(0, 200);
  const pair = /^([^()（）]+)[(（]([^()（）]+)[)）]$/u.exec(title);
  return (pair ? pair.slice(1) : [title]).map((part) => part.replace(/[《》]/g, "").trim()).filter(Boolean);
}

export function fanqieTitleMatch(book: MetadataCandidate, query: string) {
  const title = book.title || "";
  const aliases = new Set(book.fanqie?.aliases ?? []);
  const related = new Set<string>();
  const start = book.description?.slice(0, 800) ?? "";
  for (const match of start.matchAll(/(?:^|【|\[|[\r\n])\s*(别名|原名|又名|曾用名|[^【】\n：:]{0,18}短剧)[：:]\s*([^】\]\n]{1,300})/gu)) {
    const names = match[1]!.endsWith("短剧") ? related : aliases;
    for (const value of match[2]!.replace(/等[。！]?$/u, "").split(/[、;；]/u)) {
      const name = value.replace(/[《》]/g, "").trim();
      if (name.length >= 2 && name.length <= 80) names.add(name);
    }
  }
  const seen = new Set([key(title)]);
  const unique = (values: Set<string>) =>
    [...values]
      .filter((v) => {
        const id = key(v);
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .slice(0, 8);
  const confirmed = unique(aliases);
  const references = unique(related);
  const terms = fanqieTitleParts(query).map(key).filter(Boolean);
  const options = [title, ...confirmed, ...references];
  const hits = terms.map((term) => options.find((name) => key(name) === term)).filter((name): name is string => !!name);
  const exact = hits.length > 0 && hits.length === terms.length;
  const partial = terms.some((term) => options.some((name) => key(name).includes(term)));
  const heading = hits[0] ? hits[0] + (hits[1] && hits[1] !== hits[0] ? "（" + hits[1] + "）" : "") : title;
  const relatedHit = hits.some((hit) => references.includes(hit));
  const score = exact ? (relatedHit ? 3 : 4) : partial ? 2 : 0;
  return { heading, aliases: confirmed, related: references, score, relatedHit, exact };
}
