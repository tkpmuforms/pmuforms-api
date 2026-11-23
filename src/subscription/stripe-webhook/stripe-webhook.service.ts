import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserDocument } from 'src/database/schema';
import { StripeService } from 'src/stripe/stripe.service';
import Stripe from 'stripe';
import {
  ARTIST_PAID_EVENT,
  ArtistPaidEvent,
} from 'src/growth/referrals.service';

@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);

  constructor(
    // @Inject('STRIPE_CLIENT') private readonly stripe: Stripe,
    @InjectModel('users') private userModel: Model<UserDocument>,
    private readonly stripeService: StripeService,
    private readonly events: EventEmitter2,
  ) {}

  // invoice.payment_succeeded;
  // invoice.payment_failed;
  async handleInvoiceUpdates(
    eventType:
      | 'invoice.paid'
      | 'invoice.payment_failed'
      | 'invoice.payment_succeeded',
    event: Stripe.Event,
  ) {
    try {
      const invoice = event.data.object as Stripe.Invoice;

      // Extract useful info
      const stripeCustomerId = invoice.customer;

      if (!stripeCustomerId || typeof stripeCustomerId !== 'string') {
        this.logger.error(
          `'invoice.paid' stripe event- invoice.customer missing.`,
        );
        return;
      }

      this.logger.log(
        `[${eventType}] Processing invoice ${invoice.id} for customer ${stripeCustomerId}`,
      );

      if (eventType === 'invoice.payment_failed') {
        this.logger.warn(
          `[${eventType}] Payment failed for customer ${stripeCustomerId}`,
        );
      }

      const artist = await this.userModel.findOne({ stripeCustomerId });

      if (!artist) {
        this.logger.error(
          `${eventType}- ❌ artist with stripeCustomerId- ${stripeCustomerId} not found `,
        );
        return;
      }

      // get subscription and price id from invoice

      // const subscriptionId = invoice.lines.data.[0].line.parent.subscription_item_details.subscription
      const subscriptionId =
        invoice.lines.data?.[0]?.parent?.subscription_item_details
          ?.subscription;

      if (!subscriptionId) {
        this.logger.error(
          `${eventType}- ❌ subscription id not found in invoice`,
        );
        return;
      }

      const subscription =
        await this.stripeService.getSubscription(subscriptionId);
      const activePriceId = subscription.items?.data?.[0]?.price?.id;
      const currentPeriodEnd =
        subscription.items?.data?.[0]?.current_period_end;

      if (!activePriceId) {
        this.logger.warn(
          `❌ Subscription ${subscription.id} has no items or item price. Cannot set activeStripePriceId.`,
        );
      }

      await this.userModel.findByIdAndUpdate(artist._id, {
        stripeSubscriptionId: subscription.id,
        stripeSubscriptionActive: ['active', 'trialing'].includes(
          subscription.status,
        ),
        activeStripePriceId: activePriceId ?? undefined,
        stripeNextBillingDate: currentPeriodEnd
          ? new Date(currentPeriodEnd * 1000)
          : null,
        stripeLastSyncAt: new Date(),
      });

      // a real payment (not a $0 invoice from a discount): referral rewards
      if (eventType !== 'invoice.payment_failed' && invoice.amount_paid > 0) {
        this.events.emit(ARTIST_PAID_EVENT, {
          userId: artist.userId,
          channel: 'stripe',
        } satisfies ArtistPaidEvent);
      }

      return {
        isFistTimeSubscriber:
          subscription.status === 'active' &&
          subscription.billing_cycle_anchor === subscription.start_date,
      };
    } catch (error) {
      this.logger.error(
        `${eventType}- ❌ Unable to process ${eventType} event`,
        error.stack,
      );
      throw error;
    }
  }

  // customer.subscription.updated; // customer.subscription.deleted;
  async handleSubscriptionUpdates(
    eventType:
      | 'customer.subscription.updated'
      | 'customer.subscription.deleted',
    event: Stripe.Event,
  ) {
    try {
      this.logger.log(`[${eventType}] Handling subscription webhook`);

      const subscription = event.data.object as Stripe.Subscription;

      if (!subscription.customer || typeof subscription.customer !== 'string') {
        this.logger.error(
          `${eventType} event for subscription ${subscription.id} is missing a valid customer ID.`,
        );
        return;
      }
      const stripeCustomerId = subscription.customer;
      const artist = await this.userModel.findOne({
        stripeCustomerId: stripeCustomerId,
      });

      if (!artist) {
        this.logger.warn(
          `Artist not found for Stripe Customer ID: ${stripeCustomerId} from customer.subscription.updated event ${subscription.id}.`,
        );
      }
      this.logger.log(
        `[${eventType}] Updating artist ${artist?._id} for subscription ${subscription.id}`,
      );

      const currentPeriodEnd =
        (subscription as any)?.current_period_end ??
        subscription.items?.data?.[0]?.current_period_end;

      const hasRemainingTimeInPeriod =
        typeof currentPeriodEnd === 'number' &&
        currentPeriodEnd * 1000 > Date.now();

      if (eventType === 'customer.subscription.deleted') {
        if (hasRemainingTimeInPeriod) {
          await this.userModel.updateOne(
            { stripeCustomerId: stripeCustomerId },
            {
              $set: {
                stripeSubscriptionId: subscription.id,
                activeStripePriceId:
                  subscription.items &&
                  subscription.items.data &&
                  subscription.items.data.length > 0 &&
                  subscription.items.data[0].price
                    ? subscription.items.data[0].price.id
                    : null,
                stripeNextBillingDate: new Date(currentPeriodEnd * 1000),
                stripeSubscriptionActive: true,
                stripeLastSyncAt: new Date(),
              },
            },
          );
          return;
        }

        await this.userModel.updateOne(
          { stripeCustomerId: stripeCustomerId },
          {
            $set: {
              stripeSubscriptionId: null,
              activeStripePriceId: null,
              stripeNextBillingDate: null,
              stripeSubscriptionActive: false,
              stripeLastSyncAt: new Date(),
            },
          },
        );
        return;
      }

      const updateData: Partial<UserDocument> = {
        stripeSubscriptionId: subscription.id,
        activeStripePriceId:
          subscription.items &&
          subscription.items.data &&
          subscription.items.data.length > 0 &&
          subscription.items.data[0].price
            ? subscription.items.data[0].price.id
            : null,
        stripeLastSyncAt: new Date(),
      };

      updateData.stripeNextBillingDate =
        typeof currentPeriodEnd === 'number'
          ? new Date(currentPeriodEnd * 1000)
          : null;

      // Handle subscription status and active state based on cancellation status
      if (subscription.status === 'canceled') {
        // Stripe can mark a subscription as canceled while access remains valid until current_period_end
        if (hasRemainingTimeInPeriod) {
          updateData.stripeSubscriptionActive = true;
        } else {
          updateData.stripeSubscriptionActive = false;
          updateData.stripeSubscriptionId = null;
          updateData.activeStripePriceId = null;
          updateData.stripeNextBillingDate = null;
        }
      } else if (subscription.cancel_at_period_end) {
        // Subscription is scheduled for cancellation but still active
        updateData.stripeSubscriptionActive = hasRemainingTimeInPeriod;

        this.logger.log(
          `Subscription ${subscription.id} is scheduled for cancellation at period end (${currentPeriodEnd ? new Date(currentPeriodEnd * 1000).toISOString() : 'unknown'}) but remains active until then.`,
        );
      } else {
        // Normal subscription logic (not scheduled for cancellation and not canceled)
        updateData.stripeSubscriptionActive = ['active', 'trialing'].includes(
          subscription.status,
        );
      }

      await this.userModel.updateOne(
        { stripeCustomerId: stripeCustomerId },
        { $set: updateData },
      );
      this.logger.log(
        `Artist ${artist?.userId} updated for customer.subscription.updated event.`,
      );
    } catch (error) {
      this.logger.error(
        `${eventType}- ❌ Unable to process ${eventType} event`,
        error.stack,
      );
      throw error;
    }
  }
}
