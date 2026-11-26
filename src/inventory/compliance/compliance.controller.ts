import { Actor, GetActor } from 'src/auth/decorator/actor.decorator';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { GetUser, Roles } from 'src/auth/decorator';
import { UserDocument } from 'src/database/schema';
import { UserRole } from 'src/enums';
import { SubscriptionBlock } from 'src/subscription/decorators';
import { MAX_DOCUMENT_BYTES } from './compliance.constants';
import { ComplianceService, UploadedDocumentFile } from './compliance.service';
import {
  ChecklistDto,
  CreateDocumentDto,
  DocumentDetailsDto,
  ReviewDocumentDto,
} from './dto';

/** The Product Compliance Passport: documents, reviews and checklists. */
@SubscriptionBlock()
@Roles(UserRole.ARTIST)
@Controller('api/inventory')
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  // document types, evidence kinds, statuses and FDA links, for the UI
  @Get('/compliance/catalog')
  catalog() {
    return ComplianceService.catalog();
  }

  @Get('/products/:id/compliance')
  async passport(@GetUser() artist: UserDocument, @Param('id') id: string) {
    return { passport: await this.compliance.passport(artist.userId, id) };
  }

  // warnings to review before confirming a receipt
  @Get('/products/:id/receiving-check')
  async receivingCheck(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
    @Query('lotNumber') lotNumber?: string,
    @Query('expirationDate') expirationDate?: string,
  ) {
    return this.compliance.receivingCheck(artist.userId, id, {
      lotNumber,
      expirationDate,
    });
  }

  @Get('/products/:id/documents')
  async productDocuments(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      documents: await this.compliance.listForProduct(artist.userId, id),
    };
  }

  @Get('/batches/:id/documents')
  async batchDocuments(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return this.compliance.documentsForBatch(artist.userId, id);
  }

  @Post('/documents')
  async create(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Body() dto: CreateDocumentDto,
  ) {
    return {
      document: await this.compliance.create(artist.userId, actor.id, dto),
    };
  }

  @Get('/documents/:id')
  async get(@GetUser() artist: UserDocument, @Param('id') id: string) {
    return { document: await this.compliance.get(artist.userId, id) };
  }

  @Put('/documents/:id')
  async update(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: DocumentDetailsDto,
  ) {
    return {
      document: await this.compliance.update(artist.userId, actor.id, id, dto),
    };
  }

  @Post('/documents/:id/review')
  async review(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @Body() dto: ReviewDocumentDto,
  ) {
    return {
      document: await this.compliance.review(artist.userId, actor.id, id, dto),
    };
  }

  @Post('/documents/:id/file')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES } }),
  )
  async attachFile(
    @GetUser() artist: UserDocument,
    @GetActor() actor: Actor,
    @Param('id') id: string,
    @UploadedFile() file?: UploadedDocumentFile,
  ) {
    return {
      document: await this.compliance.attachFile(
        artist.userId,
        actor.id,
        id,
        file,
      ),
    };
  }

  // a link that works for 10 minutes
  @Get('/documents/:id/file')
  async fileUrl(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
    @Query('download') download?: string,
  ) {
    return this.compliance.fileUrl(artist.userId, id, download === 'true');
  }

  @Get('/categories/:id/checklist')
  async checklist(@GetUser() artist: UserDocument, @Param('id') id: string) {
    return { checklist: await this.compliance.getChecklist(artist.userId, id) };
  }

  @Put('/categories/:id/checklist')
  async setChecklist(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
    @Body() dto: ChecklistDto,
  ) {
    return {
      checklist: await this.compliance.setChecklist(
        artist.userId,
        id,
        dto.items,
      ),
    };
  }

  // back to the default list for the category
  @Delete('/categories/:id/checklist')
  async resetChecklist(
    @GetUser() artist: UserDocument,
    @Param('id') id: string,
  ) {
    return {
      checklist: await this.compliance.resetChecklist(artist.userId, id),
    };
  }
}
