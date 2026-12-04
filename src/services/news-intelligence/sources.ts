import type { TrackedAssetDefinition } from "../../config/index.js";

export interface RawNewsCandidate {
  sourceName: "SEC EDGAR" | "GDELT" | "RSS" | "SEARCH";
  title: string;
  url: string;
  publishedAt: number; // unix seconds
  snippet: string;
  ticker: string;
  companyName: string;
  importanceHint: number; // 0..100
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Response> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function fetchSecEdgarFilingsForAsset(
  asset: TrackedAssetDefinition,
  secUserAgent: string
): Promise<RawNewsCandidate[]> {
  if (!asset.cik) return [];
  try {
    const res = await fetchWithTimeout(`https://data.sec.gov/submissions/CIK${asset.cik}.json`, {
      headers: { "User-Agent": secUserAgent, Accept: "application/json" },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      filings?: {
        recent?: {
          accessionNumber?: string[];
          filingDate?: string[];
          form?: string[];
          primaryDocument?: string[];
          primaryDocDescription?: string[];
        };
      };
    };

    const recent = data.filings?.recent;
    const forms = recent?.form ?? [];
    const dates = recent?.filingDate ?? [];
    const accessions = recent?.accessionNumber ?? [];
    const docs = recent?.primaryDocument ?? [];
    const descs = recent?.primaryDocDescription ?? [];
    const cikNum = String(Number(asset.cik));

    const out: RawNewsCandidate[] = [];
    for (let i = 0; i < forms.length && out.length < 5; i++) {
      const form = forms[i];
      if (!["10-K", "10-Q", "8-K", "4", "S-1"].includes(form)) continue;
      const dateStr = dates[i];
      const ts = dateStr ? Math.floor(new Date(dateStr).getTime() / 1000) : Math.floor(Date.now() / 1000);
      const acc = (accessions[i] ?? "").replace(/-/g, "");
      const doc = docs[i] ?? "";
      const url = acc && doc
        ? `https://www.sec.gov/Archives/edgar/data/${cikNum}/${acc}/${doc}`
        : `https://www.sec.gov/edgar/browse/?CIK=${asset.cik}`;
      const desc = descs[i] || `Form ${form} filing`;
      const importanceHint = form === "10-K" || form === "10-Q" ? 85 : form === "8-K" ? 80 : 60;

      out.push({
        sourceName: "SEC EDGAR",
        title: `${asset.companyName} (${asset.underlyingTicker}) files SEC Form ${form}: ${desc}`,
        url,
        publishedAt: Number.isNaN(ts) ? Math.floor(Date.now() / 1000) : ts,
        snippet: `Official SEC EDGAR filing Form ${form} submitted on ${dateStr} (${desc}).`,
        ticker: asset.underlyingTicker,
        companyName: asset.companyName,
        importanceHint,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchGdeltNewsForAsset(
  asset: TrackedAssetDefinition
): Promise<RawNewsCandidate[]> {
  try {
    const queryTerms = asset.searchAliases.slice(0, 2).map((a) => `"${a}"`).join(" OR ");
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(
      `(${queryTerms}) sourcelang:english`
    )}&mode=ArtList&maxrecords=6&sort=DateDesc&format=json`;

    const res = await fetchWithTimeout(url, { headers: { Accept: "application/json" } });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      articles?: Array<{
        url?: string;
        title?: string;
        seendate?: string;
        domain?: string;
      }>;
    };

    const out: RawNewsCandidate[] = [];
    for (const art of data.articles ?? []) {
      if (!art.title || !art.url) continue;
      let ts = Math.floor(Date.now() / 1000);
      if (art.seendate && art.seendate.length >= 14) {
        // format YYYYMMDDHHMMSS
        const s = art.seendate;
        const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`;
        const parsed = Math.floor(new Date(iso).getTime() / 1000);
        if (!Number.isNaN(parsed)) ts = parsed;
      }

      out.push({
        sourceName: "GDELT",
        title: art.title.trim(),
        url: art.url,
        publishedAt: ts,
        snippet: `Reported by ${art.domain ?? "news outlet"} via GDELT global news index.`,
        ticker: asset.underlyingTicker,
        companyName: asset.companyName,
        importanceHint: 65,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchRssFeedForAsset(
  asset: TrackedAssetDefinition
): Promise<RawNewsCandidate[]> {
  if (!asset.isPublicEquity || !asset.yahooTicker) return [];
  try {
    const rssUrl = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(
      asset.yahooTicker
    )}&region=US&lang=en-US`;
    const res = await fetchWithTimeout(rssUrl, {
      headers: { "User-Agent": "BrokexTerminal/1.0" },
    });
    if (!res.ok) return [];
    const xml = await res.text();

    const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
    const out: RawNewsCandidate[] = [];
    for (const item of items.slice(0, 5)) {
      const titleMatch = /<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>|<title>([\s\S]*?)<\/title>/.exec(item);
      const linkMatch = /<link>([\s\S]*?)<\/link>/.exec(item);
      const dateMatch = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(item);
      const title = (titleMatch?.[1] ?? titleMatch?.[2] ?? "").trim();
      const link = (linkMatch?.[1] ?? "").trim();
      if (!title || !link) continue;
      const parsedDate = dateMatch ? Math.floor(new Date(dateMatch[1]).getTime() / 1000) : Math.floor(Date.now() / 1000);

      out.push({
        sourceName: "RSS",
        title,
        url: link,
        publishedAt: Number.isNaN(parsedDate) ? Math.floor(Date.now() / 1000) : parsedDate,
        snippet: `Financial RSS headline referencing ${asset.companyName} (${asset.underlyingTicker}).`,
        ticker: asset.underlyingTicker,
        companyName: asset.companyName,
        importanceHint: 60,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchSearchProviderNews(
  asset: TrackedAssetDefinition,
  apiKey: string
): Promise<RawNewsCandidate[]> {
  if (!apiKey) return [];
  try {
    // Supports Tavily-compatible search API when NEWS_SEARCH_PROVIDER_API_KEY is configured
    const res = await fetchWithTimeout("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query: `${asset.companyName} ${asset.underlyingTicker} stock financial news`,
        topic: "news",
        max_results: 4,
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
    };
    return (data.results ?? [])
      .filter((r) => r.title && r.url)
      .map((r) => ({
        sourceName: "SEARCH" as const,
        title: r.title!.trim(),
        url: r.url!,
        publishedAt: r.published_date
          ? Math.floor(new Date(r.published_date).getTime() / 1000) || Math.floor(Date.now() / 1000)
          : Math.floor(Date.now() / 1000),
        snippet: (r.content ?? "").slice(0, 400),
        ticker: asset.underlyingTicker,
        companyName: asset.companyName,
        importanceHint: 70,
      }));
  } catch {
    return [];
  }
}
