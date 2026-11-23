import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  AppointmentDocument,
  DEFAULT_EXPIRY_WARNING_DAYS,
  InventorySettingsDocument,
} from 'src/database/schema';
import { todayIn } from './quantities';

/** The artist's local date and expiry settings, for working out statuses. */
@Injectable()
export class InventoryClockService {
  constructor(
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('inventory-settings')
    private settingsModel: Model<InventorySettingsDocument>,
  ) {}

  // the zone of the artist's latest booking, as for client emails
  async zoneFor(artistId: string): Promise<string | null> {
    const latest = await this.appointmentModel
      .findOne({ artistId, timeZone: { $type: 'string' } })
      .sort({ createdAt: -1 })
      .select('timeZone')
      .lean<{ timeZone?: string }>();
    return latest?.timeZone ?? null;
  }

  async today(artistId: string, now = new Date()) {
    return todayIn(await this.zoneFor(artistId), now);
  }

  async settings(artistId: string) {
    const found = await this.settingsModel.findOne({ artistId }).lean<{
      expiryWarningDays: number[];
      expiryAlerts: boolean;
      lowStockAlerts: boolean;
      alertEmails: string[];
      checklists?: Record<
        string,
        { docType: string; level: 'product' | 'batch' }[]
      >;
    }>();
    return (
      found ?? {
        expiryWarningDays: DEFAULT_EXPIRY_WARNING_DAYS,
        expiryAlerts: true,
        lowStockAlerts: true,
        alertEmails: [],
        checklists: {},
      }
    );
  }

  /** Today, and how many days ahead counts as "expiring soon". */
  async context(artistId: string) {
    const [today, settings] = await Promise.all([
      this.today(artistId),
      this.settings(artistId),
    ]);
    return {
      today,
      warningDays: Math.max(0, ...settings.expiryWarningDays),
      settings,
    };
  }
}
