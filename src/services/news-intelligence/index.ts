import { TRACKED_ASSETS, type AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { Logger } from "../../utils/logger.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import {
  fetchGdeltNewsForAsset,
  fetchRssFeedForAsset,
  fetchSearchProviderNews,
  fetchSecEdgarFilingsForAsset,
} from "./sources.js";
import { computeDedupHash, synthesizeArticle } from "./synthesizer.js";

export class NewsIntelligenceService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private syncing = false;

  constructor(
    private readonly cfg: AppConfig,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger
  ) {}

  start() {
    if (!this.cfg.NEWS_ENABLED || this.running) return;
    this.running = true;
    void this.syncNews();
    this.timer = setInterval(() => {
      void this.syncNews();
    }, this.cfg.NEWS_POLL_INTERVAL_MS);
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
  }

  async syncNews(): Promise<number> {
    if (!this.cfg.NEWS_ENABLED || this.syncing) return 0;
    this.syncing = true;
    let addedCount = 0;

    try {
      for (const asset of TRACKED_ASSETS) {
        const [secItems, gdeltItems, rssItems, searchItems] = await Promise.all([
          fetchSecEdgarFilingsForAsset(asset, this.cfg.SEC_USER_AGENT),
          fetchGdeltNewsForAsset(asset),
          fetchRssFeedForAsset(asset),
          fetchSearchProviderNews(asset, this.cfg.NEWS_SEARCH_PROVIDER_API_KEY),
        ]);

        const seenHashes = new Set<string>();
        const combined = [...secItems, ...gdeltItems, ...rssItems, ...searchItems];

        for (const item of combined) {
          const hash = computeDedupHash(item.ticker, item.title, item.url);
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);

          const article = await synthesizeArticle(item, {
            apiKey: this.cfg.AI_PROVIDER_API_KEY,
            baseUrl: this.cfg.AI_PROVIDER_BASE_URL,
            model: this.cfg.AI_MODEL,
          });

          const inserted = this.repos.news.insertArticleIfNew(article);
          if (inserted) {
            addedCount++;
            this.bus.broadcast("news:new", {
              id: article.id,
              title: article.title,
              primaryTicker: article.primaryTicker,
              sentiment: article.sentiment,
              publishedAt: article.publishedAt,
            });
            if (article.importanceScore >= 75) {
              this.bus.broadcast("news:alert", {
                id: `alert-${article.id}`,
                ticker: article.primaryTicker,
                severity: article.importanceScore >= 90 ? "CRITICAL" : "HIGH",
                title: article.title,
              });
            }
          }
        }
      }

      this.repos.infra.recordProviderHealth({ providerName: "news-intelligence", status: "HEALTHY" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn({ err: msg }, "NewsIntelligenceService sync failed");
      this.repos.infra.recordProviderHealth({
        providerName: "news-intelligence",
        status: "DEGRADED",
        errorMessage: msg,
      });
    } finally {
      this.syncing = false;
    }

    return addedCount;
  }

  getNewsList(limit = 30, offset = 0) {
    return this.repos.news.listArticles(limit, offset);
  }

  getArticleById(id: string) {
    return this.repos.news.getArticleById(id);
  }

  getCompanyNews(ticker: string, limit = 30, offset = 0) {
    return this.repos.news.listArticles(limit, offset, ticker);
  }

  getAlerts(limit = 30) {
    return this.repos.news.getAlerts(limit);
  }

  getMarketDigest() {
    const articles = this.repos.news.listArticles(15, 0) as Array<Record<string, unknown>>;
    const alerts = this.repos.news.getAlerts(10);
    const summary = this.repos.news.getLatestSummary("market");
    return {
      summary: summary ?? null,
      alerts,
      latestArticles: articles,
    };
  }
}
