import { Module } from '@nestjs/common';
import { CatalogService } from './catalog.service';
import { ComplianceController } from './compliance/compliance.controller';
import { ComplianceService } from './compliance/compliance.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { InventoryClockService } from './inventory-clock.service';
import { InventoryController } from './inventory.controller';
import { InventoryLedgerService } from './inventory-ledger.service';
import { InventoryScheduler } from './inventory.scheduler';
import { StockService } from './stock.service';
import { UsageService } from './usage.service';

@Module({
  controllers: [InventoryController, ComplianceController],
  providers: [
    InventoryLedgerService,
    InventoryClockService,
    CatalogService,
    ComplianceService,
    FirebaseService,
    StockService,
    UsageService,
    InventoryScheduler,
  ],
  exports: [UsageService],
})
export class InventoryModule {}
