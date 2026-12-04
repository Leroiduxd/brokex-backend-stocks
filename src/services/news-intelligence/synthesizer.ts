import { createHash } from "node:crypto";
import type { RawNewsCandidate } from "./sources.js";

export interface SynthesizedNewsArticle {
  id: string;
  title: string;
  slug: string;
  primaryTicker: string;
  tickers: string[];
  headlineSummary: string;
  facts: string[];
  aiInterpretation: string;
  articleBodyMarkdown: string;
  sentiment: "BULLISH" | "BEARISH" | "NEUTRAL" | "MIXED";
  importanceScore: number;
  dedupHash: string;
  publishedAt: number;
  aiGeneratedAt: number;
  sources: Array<{
    sourceName: string;
    sourceTitle: string;
    sourceUrl: string;
    publishedAt: number | null;
  }>;
  entities: Array<{
    ticker: string;
    companyName: string;
    relevanceScore: number;
  }>;
}

export function computeDedupHash(ticker: string, title: string, url: string): string {
  const normTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return createHash("sha256")
    .update(`${ticker.toUpperCase()}:${normTitle}:${url.split("?")[0]}`)
    .digest("hex");
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

function inferSentiment(text: string): "BULLISH" | "BEARISH" | "NEUTRAL" | "MIXED" {
  const lower = text.toLowerCase();
  const bull = ["beat", "surge", "growth", "record", "launch", "approval", "upgrade", "profit"].filter((w) =>
    lower.includes(w)
  ).length;
  const bear = ["miss", "lawsuit", "investigation", "recall", "downgrade", "decline", "loss", "delay"].filter((w) =>
    lower.includes(w)
  ).length;
  if (bull > 0 && bear > 0) return "MIXED";
  if (bull > bear) return "BULLISH";
  if (bear > bull) return "BEARISH";
  return "NEUTRAL";
}

export async function synthesizeArticle(
  candidate: RawNewsCandidate,
  aiConfig: { apiKey: string; baseUrl: string; model: string }
): Promise<SynthesizedNewsArticle> {
  const now = Math.floor(Date.now() / 1000);
  const dedupHash = computeDedupHash(candidate.ticker, candidate.title, candidate.url);
  const id = `news-${dedupHash.slice(0, 16)}`;

  const confirmedFacts = [
    `Source (${candidate.sourceName}) published "${candidate.title}" on ${new Date(
      candidate.publishedAt * 1000
    ).toISOString()}.`,
    candidate.snippet,
    `Primary reference URL: ${candidate.url}`,
  ];

  let aiInterpretation = `AI Market Context: This ${candidate.sourceName} item concerns ${candidate.companyName} (${candidate.ticker}). Traders monitoring ${candidate.ticker}c on Base should evaluate official primary filings and Aerodrome TWAP / Chainlink market alignment independently before acting. This interpretation does not introduce external price claims.`;
  let sentiment = inferSentiment(`${candidate.title} ${candidate.snippet}`);
  let headlineSummary = candidate.snippet;
  let importanceScore = candidate.importanceHint;

  if (aiConfig.apiKey) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 15_000);
      const res = await fetch(`${aiConfig.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${aiConfig.apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: aiConfig.model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                "You are a factual financial news analyst. Summarize ONLY the facts provided in the prompt. NEVER fabricate quotes, numbers, earnings figures, or events. Return JSON with keys: headlineSummary (string), facts (string[]), aiInterpretation (string), sentiment ('BULLISH'|'BEARISH'|'NEUTRAL'|'MIXED'), importanceScore (integer 0-100).",
            },
            {
              role: "user",
              content: JSON.stringify({
                company: candidate.companyName,
                ticker: candidate.ticker,
                source: candidate.sourceName,
                title: candidate.title,
                publishedAtIso: new Date(candidate.publishedAt * 1000).toISOString(),
                snippet: candidate.snippet,
                url: candidate.url,
              }),
            },
          ],
        }),
      });
      clearTimeout(t);

      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content;
        if (content) {
          const parsed = JSON.parse(content) as {
            headlineSummary?: string;
            facts?: string[];
            aiInterpretation?: string;
            sentiment?: "BULLISH" | "BEARISH" | "NEUTRAL" | "MIXED";
            importanceScore?: number;
          };
          if (parsed.headlineSummary) headlineSummary = parsed.headlineSummary;
          if (Array.isArray(parsed.facts) && parsed.facts.length > 0) {
            confirmedFacts.splice(0, confirmedFacts.length, ...parsed.facts);
          }
          if (parsed.aiInterpretation) aiInterpretation = parsed.aiInterpretation;
          if (parsed.sentiment) sentiment = parsed.sentiment;
          if (typeof parsed.importanceScore === "number") {
            importanceScore = Math.max(0, Math.min(100, Math.round(parsed.importanceScore)));
          }
        }
      }
    } catch {
      // Deterministic grounded fallback already populated above
    }
  }

  const articleBodyMarkdown = [
    `## ${candidate.title}`,
    "",
    `> **Summary:** ${headlineSummary}`,
    "",
    "### Confirmed Source Facts",
    ...confirmedFacts.map((f) => `- ${f}`),
    "",
    "### AI Market Interpretation",
    aiInterpretation,
    "",
    "### Primary Sources",
    `- [${candidate.sourceName}: ${candidate.title}](${candidate.url})`,
  ].join("\n");

  return {
    id,
    title: candidate.title,
    slug: slugify(candidate.title),
    primaryTicker: candidate.ticker,
    tickers: [candidate.ticker],
    headlineSummary,
    facts: confirmedFacts,
    aiInterpretation,
    articleBodyMarkdown,
    sentiment,
    importanceScore,
    dedupHash,
    publishedAt: candidate.publishedAt,
    aiGeneratedAt: now,
    sources: [
      {
        sourceName: candidate.sourceName,
        sourceTitle: candidate.title,
        sourceUrl: candidate.url,
        publishedAt: candidate.publishedAt,
      },
    ],
    entities: [
      {
        ticker: candidate.ticker,
        companyName: candidate.companyName,
        relevanceScore: 100,
      },
    ],
  };
}
