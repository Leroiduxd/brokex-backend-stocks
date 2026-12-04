import type { SqliteDb } from "../index.js";
import { BlockchainRepository } from "./blockchainRepo.js";
import { VaultRepository } from "./vaultRepo.js";
import { FifoRepository } from "./fifoRepo.js";
import { TradingRepository } from "./tradingRepo.js";
import { MarketDataRepository } from "./marketDataRepo.js";
import { NewsRepository } from "./newsRepo.js";
import { InfraRepository } from "./infraRepo.js";

export interface Repositories {
  blockchain: BlockchainRepository;
  vault: VaultRepository;
  fifo: FifoRepository;
  trading: TradingRepository;
  marketData: MarketDataRepository;
  news: NewsRepository;
  infra: InfraRepository;
}

export function createRepositories(db: SqliteDb): Repositories {
  return {
    blockchain: new BlockchainRepository(db),
    vault: new VaultRepository(db),
    fifo: new FifoRepository(db),
    trading: new TradingRepository(db),
    marketData: new MarketDataRepository(db),
    news: new NewsRepository(db),
    infra: new InfraRepository(db),
  };
}

export {
  BlockchainRepository,
  VaultRepository,
  FifoRepository,
  TradingRepository,
  MarketDataRepository,
  NewsRepository,
  InfraRepository,
};
