import { Actor, GetActor } from 'src/auth/decorator/actor.decorator';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { GetUser, Roles } from 'src/auth/decorator';
import { UserDocument } from 'src/database/schema';
import {
  BatchStatus,
  InventoryTxnType,
  ProductStatus,
  UserRole,
} from 'src/enums';
import {
  ArtistSubscriptionRequired,
  SubscriptionBlock,
} from 'src/subscription/decorators';
import { CatalogService, StockStatus } from './catalog.service';
import {
  AdjustStockDto,
  CategoryDto,
  HoldBatchDto,
  InventorySettingsDto,
  ManufacturerDto,
  ProductDto,
  ReceiveStockDto,
  RecordUsageDto,
  ReleaseBatchDto,
  ReverseUsageDto,
  SupplierDto,
} from './dto';
import { UNITS } from './inventory.constants';
import { StockService } from './stock.service';
import { UsageService } from './usage.service';

/**
 * Inventory for paid artists. Everything is scoped to the signed-in artist
 * (the business); every change records who made it.
 */
@SubscriptionBlock()
@Roles(UserRole.ARTIST)
@Controller('api/inventory')
export class InventoryController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly stock: StockService,
    private readonly usage: UsageService,
  ) {}

  @Get('/overview')
  overview(@GetUser() artist: UserDocument) {
    return this.stock.overview(artist.userId);
  }

  @Get('/units')
  units() {
    return { units: UNITS };
  }

  // ------------------------------------------------------------ categories

  @Get('/categories')
  async categories(@GetUser() artist: UserDocument) {
    return { categories: await this.catalog.listCategories(artist.userId) };
  }

  @Post('/categories')
  async createCategory(
    @GetUser() artist: UserDocument,
    @Body() dto: CategoryDto,
  ) {
    return {
      category: await this.catalog.createCategory(artist.userId, dto.name),
    };
  }

  // --------------------------------------------------------- manufacturers

  @Get('/manufacturers')
  async manufacturers(
    @GetUser() artist: UserDocument,
    @Query('includeArchived') includeArchived?: string,
  ) {
    return {
      manufacturers: await this.catalog.listManufacturers(
        artist.userId,
        includeArchived === 'true',
      ),
    };
  }

  @Post('/manufacturers')
  async createManufacturer(
    @GetUser() artist: UserDocument,
    @Body() dto: ManufacturerDto,
  ) {
    return {
      manufacturer: await this.catalog.createManufacturer(artist.userId, dto),
    };
  }

  @Put('/manufacturers/:id')
  async updateManufacturer(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
    @Body() dto: ManufacturerDto,
  ) {
    return {
      manufacturer: await this.catalog.updateManufacturer(
        artist.userId,
        id,
        dto,
      ),
    };
  }

  @Post('/manufacturers/:id/archive')
  async archiveManufacturer(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      manufacturer: await this.catalog.archiveManufacturer(
        artist.userId,
        id,
        true,
      ),
    };
  }

  @Post('/manufacturers/:id/unarchive')
  async unarchiveManufacturer(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      manufacturer: await this.catalog.archiveManufacturer(
        artist.userId,
        id,
        false,
      ),
    };
  }

  // ------------------------------------------------------------- suppliers

  @Get('/suppliers')
  async suppliers(
    @GetUser() artist: UserDocument,
    @Query('includeArchived') includeArchived?: string,
  ) {
    return {
      suppliers: await this.catalog.listSuppliers(
        artist.userId,
        includeArchived === 'true',
      ),
    };
  }

  @Post('/suppliers')
  async createSupplier(
    @GetUser() artist: UserDocument,
    @Body() dto: SupplierDto,
  ) {
    return { supplier: await this.catalog.createSupplier(artist.userId, dto) };
  }

  @Put('/suppliers/:id')
  async updateSupplier(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
    @Body() dto: SupplierDto,
  ) {
    return {
      supplier: await this.catalog.updateSupplier(artist.userId, id, dto),
    };
  }

  @Post('/suppliers/:id/archive')
  async archiveSupplier(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      supplier: await this.catalog.archiveSupplier(artist.userId, id, true),
    };
  }

  @Post('/suppliers/:id/unarchive')
  async unarchiveSupplier(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      supplier: await this.catalog.archiveSupplier(artist.userId, id, false),
    };
  }

  // -------------------------------------------------------------- products

  @Get('/products')
  async products(
    @GetUser() artist: UserDocument,
    @Query('q') q?: string,
    @Query('categoryId') categoryId?: string,
    @Query('manufacturerId') manufacturerId?: string,
    @Query('status') status?: ProductStatus | 'all',
    @Query('stockStatus') stockStatus?: StockStatus,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ) {
    const filters = { q, categoryId, manufacturerId, status, stockStatus };
    // without a page: every product, for the pickers and older apps
    if (!page) {
      return {
        products: await this.catalog.listProducts(artist.userId, filters),
      };
    }
    return this.catalog.listProductsPage(artist.userId, {
      ...filters,
      page: Number(page) || 1,
      perPage: perPage ? Number(perPage) : undefined,
    });
  }

  @Post('/products')
  async createProduct(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Body() dto: ProductDto,
  ) {
    return {
      product: await this.catalog.createProduct(artist.userId, actor.id, dto),
    };
  }

  @Get('/products/:id')
  async product(@GetUser() artist: UserDocument, @Param('id') id: string) {
    return { product: await this.catalog.getProduct(artist.userId, id) };
  }

  @Put('/products/:id')
  async updateProduct(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
    @Body() dto: ProductDto,
  ) {
    return {
      product: await this.catalog.updateProduct(artist.userId, id, dto),
    };
  }

  @Post('/products/:id/archive')
  async archiveProduct(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return { product: await this.catalog.setArchived(artist.userId, id, true) };
  }

  @Post('/products/:id/unarchive')
  async unarchiveProduct(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      product: await this.catalog.setArchived(artist.userId, id, false),
    };
  }

  // the batches of a product, marked usable or not, for picking one
  @Get('/products/:id/batches-for-use')
  async batchesForUse(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return { batches: await this.usage.batchesForUse(artist.userId, id) };
  }

  @Get('/products/:id/usages')
  async productUsages(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      usages: await this.stock.usageReport(artist.userId, { productId: id }),
    };
  }

  // ------------------------------------------------------- stock & batches

  @Post('/receive')
  async receive(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Body() dto: ReceiveStockDto,
  ) {
    return {
      batch: await this.stock.receive(artist.userId, actor.id, dto),
    };
  }

  @Get('/batches')
  async batches(
    @GetUser() artist: UserDocument,
    @Query('productId') productId?: string,
    @Query('q') q?: string,
    @Query('status') status?: BatchStatus,
  ) {
    return {
      batches: await this.stock.listBatches(artist.userId, {
        productId,
        q,
        status,
      }),
    };
  }

  @Get('/batches/:id')
  async batch(@GetUser() artist: UserDocument, @Param('id') id: string) {
    return { batch: await this.stock.getBatch(artist.userId, id) };
  }

  @Post('/batches/:id/adjust')
  async adjust(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: AdjustStockDto,
  ) {
    return {
      batch: await this.stock.adjust(artist.userId, actor.id, id, dto),
    };
  }

  // quarantine or recall
  @Post('/batches/:id/hold')
  async hold(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: HoldBatchDto,
  ) {
    return {
      batch: await this.stock.hold(artist.userId, actor.id, id, dto),
    };
  }

  @Post('/batches/:id/release')
  async release(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: ReleaseBatchDto,
  ) {
    return {
      batch: await this.stock.release(artist.userId, actor.id, id, dto.reason),
    };
  }

  @Get('/transactions')
  async transactions(
    @GetUser() artist: UserDocument,
    @Query('productId') productId?: string,
    @Query('batchId') batchId?: string,
    @Query('type') type?: InventoryTxnType,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ) {
    return this.stock.listTransactions(artist.userId, {
      productId,
      batchId,
      type,
      from,
      to,
      page: page ? Number(page) : undefined,
      perPage: perPage ? Number(perPage) : undefined,
    });
  }

  // ----------------------------------------------------- client treatments

  @Get('/appointments/:appointmentId/usages')
  async appointmentUsages(
    @GetUser() artist: UserDocument,
    @Param('appointmentId') appointmentId: string,
  ) {
    return {
      usages: await this.usage.listForAppointment(artist.userId, appointmentId),
    };
  }

  // recording new usage needs a subscription; seeing and undoing it doesn't
  @ArtistSubscriptionRequired()
  @Post('/appointments/:appointmentId/usages')
  async recordUsage(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('appointmentId') appointmentId: string,
    @Body() dto: RecordUsageDto,
  ) {
    return {
      usage: await this.usage.record(
        artist.userId,
        actor.id,
        appointmentId,
        dto,
      ),
    };
  }

  @Post('/usages/:id/reverse')
  async reverseUsage(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: ReverseUsageDto,
  ) {
    return {
      usage: await this.usage.reverse(artist.userId, actor.id, id, dto),
    };
  }

  @Get('/customers/:customerId/usages')
  async customerUsages(
    @GetUser() artist: UserDocument,
    @Param('customerId') customerId: string,
  ) {
    return {
      usages: await this.usage.listForCustomer(artist.userId, customerId),
    };
  }

  // -------------------------------------------------------------- settings

  @Get('/settings')
  async settings(@GetUser() artist: UserDocument) {
    return { settings: await this.stock.getSettings(artist.userId) };
  }

  @Patch('/settings')
  async updateSettings(
    @GetUser() artist: UserDocument,
    @Body() dto: InventorySettingsDto,
  ) {
    return {
      settings: await this.stock.updateSettings(artist.userId, dto),
    };
  }
}
