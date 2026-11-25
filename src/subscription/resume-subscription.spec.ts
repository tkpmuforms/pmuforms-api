import { BadRequestException } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';

/** Undoing a cancellation while the paid period is still running. */
describe('resuming a cancelled subscription', () => {
  const artist = { userId: 'a1', stripeSubscriptionId: 'sub_1' };
  let stripe: { getSubscription: jest.Mock; updateSubscription: jest.Mock };
  let service: SubscriptionService;

  const build = (found: unknown = artist) => {
    stripe = {
      getSubscription: jest.fn(),
      updateSubscription: jest
        .fn()
        .mockResolvedValue({ id: 'sub_1', cancel_at_period_end: false }),
    };
    const users = { findOne: jest.fn().mockResolvedValue(found) };
    const config = { get: jest.fn() };
    service = new SubscriptionService(
      users as never,
      config as never,
      {} as never,
      {} as never,
      stripe as never,
      {} as never,
    );
  };

  it('turns renewal back on', async () => {
    build();
    stripe.getSubscription.mockResolvedValue({
      status: 'active',
      cancel_at_period_end: true,
      cancel_at: 1798000000,
    });

    await expect(service.resumeSubscription('a1')).resolves.toMatchObject({
      cancel_at_period_end: false,
    });
    expect(stripe.updateSubscription).toHaveBeenCalledWith({
      subscriptionId: 'sub_1',
      cancelAtPeriodEnd: false,
    });
  });

  it('leaves a subscription that was never cancelled alone', async () => {
    build();
    const live = {
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
    };
    stripe.getSubscription.mockResolvedValue(live);

    await expect(service.resumeSubscription('a1')).resolves.toBe(live);
    expect(stripe.updateSubscription).not.toHaveBeenCalled();
  });

  it('sends people to the plans once it has ended', async () => {
    build();
    stripe.getSubscription.mockResolvedValue({
      status: 'canceled',
      cancel_at_period_end: false,
    });

    await expect(service.resumeSubscription('a1')).rejects.toThrow(
      new BadRequestException(
        'Your subscription has ended. Choose a plan to subscribe again.',
      ),
    );
    expect(stripe.updateSubscription).not.toHaveBeenCalled();
  });

  it("says so when there's nothing to resume", async () => {
    build({ userId: 'a1' });
    await expect(service.resumeSubscription('a1')).rejects.toThrow(
      "You don't have a subscription to resume.",
    );
  });
});
