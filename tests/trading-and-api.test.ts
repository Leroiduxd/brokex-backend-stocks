import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBrokexApp, type BrokexAppContext } from "../src/server.js";

describe("REST API, Initial Restrictions, Market Universe & News", () => {
  let ctx: BrokexAppContext;

  beforeAll(async () => {
    ctx = await buildBrokexApp({
      configOverrides: {
        DATABASE_PATH: ":memory:",
        SHORT_ENABLED: "false",
        AAVE_ENABLED: "false",
        LONG_ENABLED: "true",
        BOT_DRY_RUN: "true",
        BOT_EXECUTION_ENABLED: "false",
        CDP_API_KEY_SECRET: "super-secret-value-never-expose",
        KEEPER_SIGNER_PRIVATE_KEY: "",
      },
      startBackgroundWorkers: false,
      skipDiscovery: true,
    });

    // Seed NVDAc as registered & active in SQLite for API assertions
    ctx.db
      .prepare(
        `UPDATE asset_metadata SET brokex_registered = 1, brokex_active = 1, brokex_long_enabled = 1, brokex_short_enabled = 0
         WHERE symbol = 'NVDAc'`
      )
      .run();

    // Seed a sample sourced news article
    ctx.repos.news.insertArticleIfNew({
      id: "news-test-nvda-1",
      title: "NVIDIA Corporation files Form 8-K",
      slug: "nvidia-corporation-files-form-8k",
      primaryTicker: "NVDA",
      tickers: ["NVDA"],
      headlineSummary: "NVIDIA filed a current report Form 8-K with the SEC.",
      facts: ["Official SEC filing submitted on 2026-12-01."],
      aiInterpretation: "AI interpretation: Routine regulatory disclosure.",
      articleBodyMarkdown: "## NVIDIA Form 8-K",
      sentiment: "NEUTRAL",
      importanceScore: 80,
      dedupHash: "dedup-nvda-1",
      publishedAt: 1700000000,
      aiGeneratedAt: 1700000100,
      sources: [
        {
          sourceName: "SEC EDGAR",
          sourceTitle: "Form 8-K",
          sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0001045810",
          publishedAt: 1700000000,
        },
      ],
      entities: [{ ticker: "NVDA", companyName: "NVIDIA Corporation", relevanceScore: 100 }],
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("exposes all 8 tracked assets with NVDAc enabled for LONG and SpaceX marked non-public without fabricated Yahoo data", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/assets" });
    expect(res.statusCode).toBe(200);
    const assets = res.json() as Array<{
      symbol: string;
      isPublicEquity: boolean;
      brokexTrading: { availableForTrading: boolean; longEnabled: boolean; shortEnabled: boolean };
    }>;
    expect(assets.length).toBe(8);

    const nvda = assets.find((a) => a.symbol === "NVDAc");
    expect(nvda?.brokexTrading.availableForTrading).toBe(true);
    expect(nvda?.brokexTrading.longEnabled).toBe(true);
    expect(nvda?.brokexTrading.shortEnabled).toBe(false);

    const others = assets.filter((a) => a.symbol !== "NVDAc");
    expect(others.length).toBe(7);
    for (const a of others) {
      expect(a.brokexTrading.availableForTrading).toBe(false);
      expect(a.brokexTrading.shortEnabled).toBe(false);
    }

    const spcxRes = await ctx.app.inject({ method: "GET", url: "/api/v1/market-data/SPCXc" });
    expect(spcxRes.statusCode).toBe(200);
    const spcx = spcxRes.json() as {
      asset: { is_public_equity: number };
      sources: { yahoo: { available: boolean } };
    };
    expect(spcx.asset.is_public_equity).toBe(0);
    expect(spcx.sources.yahoo.available).toBe(false);
  });

  it("enforces SHORT disabled across Trading endpoints and Aave disabled in Vault endpoints", async () => {
    const vaultRes = await ctx.app.inject({ method: "GET", url: "/api/v1/vault/overview" });
    expect(vaultRes.statusCode).toBe(200);
    expect(vaultRes.json().aaveStatus).toBe("DISABLED");
    expect(vaultRes.json().aaveSuppliedUsdc).toBe("0");

    const shortPosRes = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/trading/positions?direction=SHORT",
    });
    expect(shortPosRes.statusCode).toBe(200);
    expect(shortPosRes.json().disabled).toBe(true);
    expect(shortPosRes.json().positions).toEqual([]);

    const shortOrdRes = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/trading/orders?direction=SHORT",
    });
    expect(shortOrdRes.statusCode).toBe(200);
    expect(shortOrdRes.json().disabled).toBe(true);
  });

  it("serves News & Alerts endpoints and never leaks secrets in /api/v1/config", async () => {
    const newsRes = await ctx.app.inject({ method: "GET", url: "/api/v1/news/company/NVDA" });
    expect(newsRes.statusCode).toBe(200);
    expect(newsRes.json().length).toBe(1);

    const alertsRes = await ctx.app.inject({ method: "GET", url: "/api/v1/news/alerts" });
    expect(alertsRes.statusCode).toBe(200);
    expect(alertsRes.json().length).toBe(1);

    const cfgRes = await ctx.app.inject({ method: "GET", url: "/api/v1/config" });
    expect(cfgRes.statusCode).toBe(200);
    const bodyText = cfgRes.body;
    expect(bodyText).not.toContain("super-secret-value-never-expose");
    expect(bodyText).not.toContain("KEEPER_SIGNER_PRIVATE_KEY");

    const monRes = await ctx.app.inject({ method: "GET", url: "/api/v1/monitoring/overview" });
    expect(monRes.statusCode).toBe(200);
    expect(monRes.json().health.sqlite.ok).toBe(true);

    const docsRes = await ctx.app.inject({ method: "GET", url: "/api/v1/docs" });
    expect(docsRes.statusCode).toBe(200);
    expect(docsRes.json().endpointsCount).toBeGreaterThanOrEqual(35);
    expect(docsRes.json().websocketEventsCount).toBe(16);
  });
});
