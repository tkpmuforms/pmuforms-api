import { FirebaseService } from './firebase.service';
import {
  rewriteStrings,
  storedFileKey,
  storedUrlFromSignedUrl,
} from './storage-urls';

const BUCKET = 'pmu-test.appspot.com';
const stored = (path: string, token = 'tok') =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(
    path,
  )}?alt=media&token=${token}`;
const signedFor = (bucket: string, path: string) =>
  `https://storage.googleapis.com/${bucket}/${path
    .split('/')
    .map(encodeURIComponent)
    .join(
      '/',
    )}?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Expires=3600&X-Goog-Signature=abc123`;

const getSignedUrl = jest.fn();
jest.mock('firebase-admin', () => ({
  __esModule: true,
  default: {
    apps: [{}],
    storage: () => ({
      bucket: (bucket: string) => ({
        file: (path: string) => ({
          getSignedUrl: (opts: unknown) => getSignedUrl(bucket, path, opts),
        }),
      }),
    }),
  },
}));

const service = () =>
  new FirebaseService({
    get: (key: string) =>
      key === 'FIREBASE_STORAGE_BUCKET' ? BUCKET : undefined,
  } as never);

describe('signed links', () => {
  beforeEach(() => {
    getSignedUrl.mockReset();
    getSignedUrl.mockImplementation(async (bucket: string, path: string) => [
      signedFor(bucket, path),
    ]);
  });

  it('replace every stored link in a response, and only ours', async () => {
    const body = {
      notes: [
        { imageUrl: stored('images/a1/one.jpg') },
        { imageUrl: stored('images/a1/one.jpg') },
        { html: `<img src=\\"${stored('healing-photos/c1/h.jpg')}\\">` },
      ],
      website: 'https://example.com/photo.jpg',
      other: stored('x.jpg').replace(BUCKET, 'not-ours.appspot.com'),
    };
    const out = await service().signStoredLinks(body);

    expect(out.notes[0].imageUrl).toBe(signedFor(BUCKET, 'images/a1/one.jpg'));
    expect(out.notes[1].imageUrl).toBe(out.notes[0].imageUrl);
    expect(out.notes[2].html).toContain(
      signedFor(BUCKET, 'healing-photos/c1/h.jpg'),
    );
    expect(out.website).toBe(body.website);
    expect(out.other).toBe(body.other);
    expect(JSON.stringify(out.notes)).not.toContain('token=');
    // signed once per file
    expect(getSignedUrl).toHaveBeenCalledTimes(2);
    expect(getSignedUrl.mock.calls[0][2]).toMatchObject({
      action: 'read',
      version: 'v4',
    });
  });

  it('leave bodies without links, and non-JSON bodies, alone', async () => {
    const plain = { ok: true };
    expect(await service().signStoredLinks(plain)).toBe(plain);
    const buf = Buffer.from('x');
    expect(await service().signStoredLinks(buf)).toBe(buf);
    expect(await service().signStoredLinks('text')).toBe('text');
  });

  it('fall back to the stored link if signing fails', async () => {
    getSignedUrl.mockRejectedValue(new Error('no key'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const body = { imageUrl: stored('images/a1/two.jpg') };
    expect(await service().signStoredLinks({ ...body })).toEqual(body);
  });

  it('come back in requests as the stable link we store', async () => {
    const svc = service();
    const out = await svc.signStoredLinks({
      imageUrl: stored('images/a1/photo one.jpg'),
    });
    const request = {
      note: 'edited',
      imageUrl: out.imageUrl,
      list: [out.imageUrl],
    };
    svc.unsignStoredLinks(request);

    expect(request.imageUrl).toBe(
      `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(
        'images/a1/photo one.jpg',
      )}?alt=media`,
    );
    expect(request.list[0]).toBe(request.imageUrl);
    expect(request.note).toBe('edited');
    // the same file, whichever form the link is in
    expect(storedFileKey(request.imageUrl)).toBe(
      storedFileKey(stored('images/a1/photo one.jpg')),
    );
  });

  it("don't rewrite someone else's signed links", () => {
    const foreign = signedFor('not-ours.appspot.com', 'a/b.jpg');
    expect(storedUrlFromSignedUrl(foreign, new Set([BUCKET]))).toBeNull();
    const body = { url: foreign };
    rewriteStrings(body, (s) => storedUrlFromSignedUrl(s, new Set([BUCKET])));
    expect(body.url).toBe(foreign);
  });
});
