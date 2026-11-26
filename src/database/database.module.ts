// src/database/database.module.ts
import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  AppointmentSchema,
  ClientMessageSchema,
  CustomerSchema,
  FilledFormSchema,
  FormLinkSchema,
  FormTemplateSchema,
  IntegrationSchema,
  MessageSchema,
  RelationshipSchema,
  ReminderSchema,
  ServiceSchema,
  UrlSchema,
  UserSchema,
  ProductCategorySchema,
  ManufacturerSchema,
  SupplierSchema,
  ProductSchema,
  InventoryBatchSchema,
  ProductUsageSchema,
  InventorySettingsSchema,
  ComplianceDocumentSchema,
  PaymentRequestSchema,
  TeamMemberSchema,
} from './schema';
import { AppConfigService } from 'src/config/config.service';
import { AppConfigModule } from 'src/config/config.module';

@Global()
@Module({
  imports: [
    AppConfigModule, // Ensure ConfigModule is imported to access ConfigService
    MongooseModule.forRootAsync({
      imports: [AppConfigModule],
      useFactory: async (configService: AppConfigService) => ({
        uri: configService.get('MONGO_URI'),
      }),
      inject: [AppConfigService],
    }),
    MongooseModule.forFeature([
      { name: 'users', schema: UserSchema },
      { name: 'customers', schema: CustomerSchema },
      { name: 'relationships', schema: RelationshipSchema },
      { name: 'services', schema: ServiceSchema },
      { name: 'appointments', schema: AppointmentSchema },
      { name: 'form-templates', schema: FormTemplateSchema },
      { name: 'filled-forms', schema: FilledFormSchema },
      { name: 'urls', schema: UrlSchema },
      { name: 'messages', schema: MessageSchema },
      { name: 'reminders', schema: ReminderSchema },
      { name: 'integrations', schema: IntegrationSchema },
      { name: 'form-links', schema: FormLinkSchema },
      { name: 'client-messages', schema: ClientMessageSchema },
      { name: 'product-categories', schema: ProductCategorySchema },
      { name: 'manufacturers', schema: ManufacturerSchema },
      { name: 'suppliers', schema: SupplierSchema },
      { name: 'products', schema: ProductSchema },
      { name: 'inventory-batches', schema: InventoryBatchSchema },
      { name: 'product-usages', schema: ProductUsageSchema },
      { name: 'inventory-settings', schema: InventorySettingsSchema },
      { name: 'compliance-documents', schema: ComplianceDocumentSchema },
      { name: 'payment-requests', schema: PaymentRequestSchema },
      { name: 'team-members', schema: TeamMemberSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class DatabaseModule {}
