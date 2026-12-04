import type { SqliteDb } from "../index.js";

export class NewsRepository {
  constructor(private readonly db: SqliteDb) {}

  insertArticleIfNew(article: {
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
    sources: Array<{ sourceName: string; sourceTitle: string; sourceUrl: string; publishedAt: number | null }>;
    entities: Array<{ ticker: string; companyName: string; relevanceScore: number }>;
  }): boolean {
    const now = Math.floor(Date.now() / 1000);
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO news_articles (
            id, title, slug, primary_ticker, tickers_json, headline_summary,
            facts_json, ai_interpretation, article_body_markdown, sentiment,
            importance_score, dedup_hash, published_at, ai_generated_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(dedup_hash) DO NOTHING`
        )
        .run(
          article.id,
          article.title,
          article.slug,
          article.primaryTicker.toUpperCase(),
          JSON.stringify(article.tickers),
          article.headlineSummary,
          JSON.stringify(article.facts),
          article.aiInterpretation,
          article.articleBodyMarkdown,
          article.sentiment,
          article.importanceScore,
          article.dedupHash,
          article.publishedAt,
          article.aiGeneratedAt,
          now
        );
      if (res.changes === 0) return false;

      const srcStmt = this.db.prepare(
        `INSERT INTO news_sources (article_id, source_name, source_title, source_url, published_at, retrieved_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const s of article.sources) {
        srcStmt.run(article.id, s.sourceName, s.sourceTitle, s.sourceUrl, s.publishedAt, now);
      }

      const entStmt = this.db.prepare(
        `INSERT INTO news_entities (article_id, ticker, company_name, relevance_score)
         VALUES (?, ?, ?, ?)`
      );
      for (const e of article.entities) {
        entStmt.run(article.id, e.ticker.toUpperCase(), e.companyName, e.relevanceScore);
      }

      if (article.importanceScore >= 75) {
        this.db
          .prepare(
            `INSERT INTO news_alerts (
              id, article_id, ticker, severity, title, message, source_urls_json, acknowledged, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            `alert-${article.id}`,
            article.id,
            article.primaryTicker.toUpperCase(),
            article.importanceScore >= 90 ? "CRITICAL" : "HIGH",
            article.title,
            article.headlineSummary,
            JSON.stringify(article.sources.map((s) => s.sourceUrl)),
            now
          );
      }
      return true;
    });
    return tx();
  }

  insertSummary(params: {
    scope: string;
    summaryMarkdown: string;
    keyDrivers: string[];
    sourceArticleIds: string[];
  }) {
    this.db
      .prepare(
        `INSERT INTO news_summaries (scope, summary_markdown, key_drivers_json, source_article_ids_json, generated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        params.scope,
        params.summaryMarkdown,
        JSON.stringify(params.keyDrivers),
        JSON.stringify(params.sourceArticleIds),
        Math.floor(Date.now() / 1000)
      );
  }

  listArticles(limit = 30, offset = 0, ticker?: string) {
    if (ticker) {
      const upper = ticker.toUpperCase().replace(/C$/, "");
      return this.db
        .prepare(
          `SELECT DISTINCT a.* FROM news_articles a
           LEFT JOIN news_entities e ON e.article_id = a.id
           WHERE a.primary_ticker = ? OR e.ticker = ?
           ORDER BY a.published_at DESC LIMIT ? OFFSET ?`
        )
        .all(upper, upper, limit, offset);
    }
    return this.db
      .prepare("SELECT * FROM news_articles ORDER BY published_at DESC LIMIT ? OFFSET ?")
      .all(limit, offset);
  }

  getArticleById(id: string) {
    const article = this.db.prepare("SELECT * FROM news_articles WHERE id = ?").get(id);
    if (!article) return null;
    const sources = this.db.prepare("SELECT * FROM news_sources WHERE article_id = ?").all(id);
    const entities = this.db.prepare("SELECT * FROM news_entities WHERE article_id = ?").all(id);
    return { article, sources, entities };
  }

  getAlerts(limit = 30) {
    return this.db.prepare("SELECT * FROM news_alerts ORDER BY created_at DESC LIMIT ?").all(limit);
  }

  getLatestSummary(scope = "market") {
    return this.db
      .prepare("SELECT * FROM news_summaries WHERE scope = ? ORDER BY generated_at DESC LIMIT 1")
      .get(scope);
  }
}
