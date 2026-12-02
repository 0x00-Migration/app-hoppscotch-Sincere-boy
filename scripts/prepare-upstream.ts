import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function prepareUpstream(upstream: string, root: string) {
  async function edit(path: string, transform: (source: string) => string) {
    const target = join(upstream, path);
    const source = await readFile(target, "utf8");
    await writeFile(target, transform(source));
  }

  const backend = "packages/hoppscotch-backend/src/";
  await copyFile(join(root, "src/backend/database.ts"), join(upstream, backend, "prisma/dopame-database.ts"));

  await edit(backend + "prisma/prisma.service.ts", (code) => {
    if (code.includes("getDopamePrismaAdapter")) return code;
    const start = code.indexOf("  private readonly pool:");
    const end = code.indexOf("  /**\n   * Locks rows");
    if (start < 0 || end <= start) throw new Error("Unrecognized upstream PrismaService");
    return code
      .slice(0, start)
      .replace("import { PrismaPg } from '@prisma/adapter-pg';\nimport pg from 'pg';\nimport { parseIntSafe } from 'src/utils';", "import { getDopamePrismaAdapter } from './dopame-database';") +
      `  constructor() {
    super({ adapter: getDopamePrismaAdapter() });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

` + code.slice(end);
  });

  await edit(backend + "main.ts", (code) => {
    code = replaceOnce(
      code,
      "import { AppModule } from './app.module';",
      `import { PrismaService } from './prisma/prisma.service';
import {
  buildDerivedEnv,
  getDefaultInfraConfigs,
  getMissingInfraConfigEntries,
} from './infra-config/helper';
import { InfraConfigEnum } from './generated/prisma/client';`,
    );
    code = replaceOnce(code, "import { json } from 'express';", `import express, { json } from 'express';
import { extname, join } from 'node:path';
import { startDopameDatabase, closeDopameDatabase } from './prisma/dopame-database';`);
    code = replaceOnce(code, "  const app = await NestFactory.create", `  const assets = process.env.HOPPSCOTCH_DOPAME_ASSETS;
  if (!assets || !process.env.ACDE_APP_DATA) {
    throw new Error('Dopame application paths are missing');
  }
  await startDopameDatabase(process.env.ACDE_APP_DATA, join(assets, 'backend-runtime/migrations'));
  const prisma = new PrismaService();
  try {
    const missing = await getMissingInfraConfigEntries(await getDefaultInfraConfigs());
    if (missing.length) await prisma.infraConfig.createMany({ data: missing });
    for (const [name, value] of Object.entries(await buildDerivedEnv())) {
      await prisma.infraConfig.update({ where: { name: name as InfraConfigEnum }, data: { value } });
    }
  } finally {
    await prisma.$disconnect();
  }
  const { AppModule } = await import('./app.module');
  const app = await NestFactory.create`);
    code = replaceOnce(code, "  await app.listen(configService.get('PORT') || 3170);", `  await app.init();
  const gateway = express();
  gateway.use('/backend', app.getHttpAdapter().getInstance());

  function spa(directory: string) {
    const router = express.Router();
    router.use(express.static(directory));
    router.use((request, response, next) => {
      if (request.method !== 'GET' || extname(request.path)) return next();
      response.sendFile(join(directory, 'index.html'));
    });
    return router;
  }

  gateway.use('/admin', spa(join(assets, 'admin')));
  gateway.use((request, response, next) => {
    if (request.path.startsWith('/backend-runtime/')) {
      response.sendStatus(404);
      return;
    }
    next();
  });
  gateway.use(spa(assets));
  const server = app.getHttpServer();
  server.removeAllListeners('request');
  server.on('request', gateway);
  await app.listen(Number(configService.get('PORT') || 3000));`);
    return replaceOnce(code, "    await app.close();", "    await app.close();\n    await closeDopameDatabase();");
  });

  await edit(backend + "app.module.ts", (code) =>
    replaceOnce(code, "path: '/graphql',", "path: '/backend/graphql',"),
  );
  await edit(backend + "auth/auth.service.ts", (code) =>
    replaceOnce(
      code,
      "import * as argon2 from 'argon2';\nimport * as bcrypt from 'bcrypt';",
      `import * as bcrypt from 'bcryptjs';
declare const Bun: {
  password: {
    hash(value: string, options: { algorithm: 'argon2id' }): Promise<string>;
    verify(value: string, hash: string): Promise<boolean>;
  };
};
const argon2 = {
  hash: (token: string) => Bun.password.hash(token, { algorithm: 'argon2id' }),
  verify: (hash: string, token: string) => Bun.password.verify(token, hash),
};`,
    ),
  );
  await edit("packages/hoppscotch-common/src/helpers/backend/GQLClient.ts", (code) =>
    replaceOnce(
      code,
      'import.meta.env.VITE_BACKEND_WS_URL ?? "wss://api.hoppscotch.io/graphql"',
      'new URL("/backend/graphql", window.location.href).href.replace(/^http/, "ws")',
    ),
  );
}

function replaceOnce(source: string, before: string, after: string) {
  if (source.includes(after)) return source;
  const first = source.indexOf(before);
  if (first === -1 || source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`Unexpected pinned upstream source near ${JSON.stringify(before)}`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}
