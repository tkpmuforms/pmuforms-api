import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from 'src/enums';
import { IntegrationsController } from 'src/integrations/integrations.controller';
import { PaymentRequestsController } from 'src/integrations/payments/payment-requests.controller';
import { InventoryController } from 'src/inventory/inventory.controller';
import { SubscriptionGuard } from './subscription.guard';

const contextFor = (
  handler: (...args: never[]) => unknown,
  request: Record<string, unknown>,
) =>
  ({
    getHandler: () => handler,
    getClass: () => Object,
    switchToHttp: () => ({ getRequest: () => request }),
  }) as never;

const artist = (subscribed: boolean) => ({
  userRole: UserRole.ARTIST,
  artistId: null,
  user: { userId: 'a1', stripeSubscriptionActive: subscribed },
});

const guard = new SubscriptionGuard(new Reflector(), {} as never);
const integrations = IntegrationsController.prototype;
const payments = PaymentRequestsController.prototype;
const inventory = InventoryController.prototype;

describe('integrations and deposits need a subscription', () => {
  const locked = [
    ['connect Square', integrations.getSquareConnectUrl],
    ['read Square services', integrations.getSquareServices],
    ['read service matching', integrations.getSquareMappings],
    ['save service matching', integrations.saveSquareMappings],
    ['request a payment', payments.create],
    ['email a payment link again', payments.resend],
    ['record a product used on a client', inventory.recordUsage],
  ] as const;

  it.each(locked)(
    'stops an unsubscribed artist: %s',
    async (_name, handler) => {
      await expect(
        guard.canActivate(contextFor(handler as never, artist(false))),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        guard.canActivate(contextFor(handler as never, artist(true))),
      ).resolves.toBe(true);
    },
  );

  const open = [
    ['see what’s connected', integrations.listIntegrations],
    ['disconnect Square', integrations.disconnectSquare],
    ['see payment requests', payments.list],
    ['check a payment', payments.refresh],
    ['cancel a payment link', payments.cancel],
    ['see products used on an appointment', inventory.appointmentUsages],
    ['undo a product used', inventory.reverseUsage],
  ] as const;

  it.each(open)('still lets a lapsed artist %s', async (_name, handler) => {
    await expect(
      guard.canActivate(contextFor(handler as never, artist(false))),
    ).resolves.toBe(true);
  });
});
