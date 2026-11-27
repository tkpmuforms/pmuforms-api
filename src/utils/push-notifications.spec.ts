import { UtilsService } from './utils.service';

const makeService = (dead: string[] = []) => {
  const userModel = { updateOne: jest.fn(async () => ({})) };
  const firebase = { sendPushNotification: jest.fn(async () => dead) };
  const service = new UtilsService(
    userModel as any,
    {} as any,
    firebase as any,
  );
  return { service, userModel, firebase };
};

describe('push notifications to the artist', () => {
  it('goes to every phone, including the old single token, once each', async () => {
    const { service, firebase, userModel } = makeService();
    await service.sendPushNotification({
      artist: {
        _id: 'u1',
        fcmTokens: ['a', 'b'],
        fcmToken: 'a',
      } as any,
      title: 'T',
      body: 'B',
      data: { type: 'healing_photo', customerId: 'c1' },
    });
    expect(firebase.sendPushNotification).toHaveBeenCalledWith({
      tokens: ['a', 'b'],
      title: 'T',
      body: 'B',
      data: { type: 'healing_photo', customerId: 'c1' },
    });
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('forgets phones Firebase says are gone', async () => {
    const { service, userModel } = makeService(['b', 'old']);
    await service.sendPushNotification({
      artist: { _id: 'u1', fcmTokens: ['a', 'b'], fcmToken: 'old' } as any,
      title: 'T',
      body: 'B',
    });
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: 'u1' },
      {
        $pull: { fcmTokens: { $in: ['b', 'old'] } },
        $unset: { fcmToken: 1 },
      },
    );
  });

  it('does nothing for an artist with no phones', async () => {
    const { service, firebase } = makeService();
    await service.sendPushNotification({
      artist: { _id: 'u1', fcmTokens: [] } as any,
      title: 'T',
      body: 'B',
    });
    await service.sendPushNotification({
      artist: undefined,
      title: 'T',
      body: 'B',
    });
    expect(firebase.sendPushNotification).not.toHaveBeenCalled();
  });
});
