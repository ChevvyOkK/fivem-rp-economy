import { oxmysql } from '@overextended/oxmysql';
import { oxmysqlSql } from './core/sql';
import { registerEconomy } from './economy/economy.events';
import { EconomyRepository } from './economy/economy.repository';
import { EconomyService } from './economy/economy.service';

// Composition root. Waits for oxmysql's connection so the first joining player isn't racing it.
oxmysql
  .awaitConnection()
  .then(() => {
    registerEconomy(new EconomyService(new EconomyRepository(oxmysqlSql)));
    console.log(`[economy] ready (${GetCurrentResourceName()})`);
  })
  .catch((err: unknown) => console.error('[economy] database connection failed', err));
