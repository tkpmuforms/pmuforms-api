import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import * as express from 'express';
import * as bodyParser from 'body-parser';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { parseTrustProxy } from './config/throttle';
import { FirebaseService } from './firebase/firebase.service';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Behind nginx every request arrives from the proxy's address; trusting it
  // lets req.ip (and so the rate limits) use the client's own address.
  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);
  const PORT = process.env.PORT ?? 3333;
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
    }),
  );

  app.enableCors({
    origin: '*', // allowing requests from all origins
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
  });

  app.use(
    bodyParser.json({
      verify: (req: any, res, buf) => {
        req.rawBody = buf;
      },
    }),
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // apps get photos as short-lived signed links (see
  // PrivateFileLinksInterceptor); when one comes back, e.g. editing a note's
  // text, store the stable link instead of one that expires
  const firebase = app.get(FirebaseService, { strict: false });
  app.use((req: express.Request, _res: express.Response, next: () => void) => {
    if (req.body && typeof req.body === 'object') {
      firebase.unsignStoredLinks(req.body);
    }
    next();
  });

  await app.listen(PORT);
  console.log(`App listening on port ${PORT}...`);
}
bootstrap();
