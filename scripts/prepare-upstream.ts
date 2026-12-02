import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function prepareUpstream(upstream: string, root: string) {
  async function edit(path: string, transform: (source: string) => string) {
    const target = join(upstream, path);
    const original = join(upstream, ".dopame-original", path);
    await mkdir(dirname(original), { recursive: true });
    let source: string;
    try {
      source = await readFile(original, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      source = await readFile(target, "utf8");
      await writeFile(original, source, { flag: "wx" });
    }
    await writeFile(target, transform(source));
  }

  const backend = "packages/hoppscotch-backend/src/";
  await copyFile(join(root, "src/backend/database.ts"), join(upstream, backend, "prisma/dopame-database.ts"));
  await copyFile(join(root, "src/backend/proxy.ts"), join(upstream, backend, "dopame-proxy.ts"));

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
import { InfraConfigEnum } from './types/InfraConfig';`,
    );
    code = replaceOnce(code, "import { json } from 'express';", `import express, { json } from 'express';
import { extname, join } from 'node:path';
import { startDopameDatabase, closeDopameDatabase } from './prisma/dopame-database';`);
    code = replaceOnce(code, "  const app = await NestFactory.create", `  const assets = process.env.HOPPSCOTCH_DOPAME_ASSETS;
  const runtime = process.env.HOPPSCOTCH_DOPAME_RUNTIME;
  if (!assets || !runtime || !process.env.ACDE_APP_DATA) {
    throw new Error('Dopame application paths are missing');
  }
  await startDopameDatabase(process.env.ACDE_APP_DATA, join(runtime, 'migrations'));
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
  const port = Number(configService.get('PORT') || 3000);
  if (process.env.HOPPSCOTCH_SMOKE_TEST === '1') {
    await app.listen(join(process.env.ACDE_APP_SOCKETS, port + '.sock'));
  } else {
    await app.listen(port);
  }`);
    code = replaceOnce(code, "    await app.close();", "    await app.close();\n    await closeDopameDatabase();");
    code = replaceOnce(
      code,
      "import { extname, join } from 'node:path';",
      "import { extname, join } from 'node:path';\nimport { proxyRequest } from './dopame-proxy';",
    );
    return replaceOnce(
      code,
      "  gateway.use('/backend', app.getHttpAdapter().getInstance());",
      "  gateway.post('/backend/proxy', proxyRequest);\n  gateway.use('/backend', app.getHttpAdapter().getInstance());",
    );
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
  await prepareLocalLogin(edit, backend);
  await edit("packages/hoppscotch-selfhost-web/vite.config.ts", (code) =>
    replaceOnce(code, "    VitePWA({", "    VitePWA({\n      disable: true,"),
  );
  await edit("packages/hoppscotch-selfhost-web/src/main.ts", (code) =>
    replaceOnce(code, '    defaultInterceptor: "browser",', '    defaultInterceptor: "proxy",'),
  );
  await edit("packages/hoppscotch-common/src/helpers/proxyUrl.ts", (code) =>
    replaceOnce(
      code,
      'export const DEFAULT_HOPP_PROXY_URL = "https://proxy.hoppscotch.io/"',
      'export const DEFAULT_HOPP_PROXY_URL = new URL("/backend/proxy", window.location.href).href',
    ),
  );
  await edit("packages/hoppscotch-common/src/components/app/Header.vue", (code) => {
    code = replaceOnce(code, "    </header>", `    </header>
    <details class="px-3 py-1">
      <summary class="cursor-pointer">Open a shared request</summary>
      <form class="my-2 flex items-center gap-2" @submit.prevent="openSharedRequest">
        <label for="dopame-share-url">Request link or code</label>
        <input id="dopame-share-url" v-model="dopameShareInput" type="text" required class="rounded border border-divider p-1" />
        <button type="submit" class="rounded border border-divider px-2 py-1">Open request</button>
        <p v-if="dopameShareError" role="alert">{{ dopameShareError }}</p>
      </form>
    </details>`);
    return replaceOnce(code, "</script>", `
const dopameShareInput = ref("")
const dopameShareError = ref("")
function openSharedRequest() {
  const value = dopameShareInput.value.trim()
  const match = value.match(/^(?:(?:https?:\\/\\/[^/]+)?\\/r\\/)?([A-Za-z0-9_-]+)\\/?$/)
  if (!match) {
    dopameShareError.value = "Enter a Hoppscotch request link or code."
    return
  }
  window.location.assign("/r/" + match[1])
}
</script>`);
  });
}

async function prepareLocalLogin(
  edit: (path: string, transform: (source: string) => string) => Promise<void>,
  backend: string,
) {
  await edit(backend + "auth/helper.ts", (code) =>
    replaceOnce(code, "  EMAIL = 'EMAIL',", "  EMAIL = 'EMAIL',\n  LOCAL = 'LOCAL',"),
  );
  await edit(backend + "infra-config/helper.ts", (code) => {
    code = replaceOnce(code, "  [AuthProvider.EMAIL]:", "  [AuthProvider.LOCAL]: [],\n    [AuthProvider.EMAIL]:");
    return replaceOnce(
      code,
      "      value: onboardingCompleteStatus.toString(),",
      "      value: (Boolean(process.env.HOPPSCOTCH_DOPAME_ASSETS) || onboardingCompleteStatus).toString(),",
    );
  });
  await edit(backend + "auth/auth.service.ts", (code) =>
    replaceOnce(code, "  getAuthProviders() {", `  async signInLocal() {
    const email = 'owner@dopame.local';
    const user = await this.prisma.user.upsert({
      where: { email },
      update: {},
      create: { email, displayName: 'Dopame user', isAdmin: true },
    });
    return this.generateAuthTokens(user.uid);
  }

  getAuthProviders() {`),
  );
  await edit(backend + "auth/auth.controller.ts", (code) => {
    code = replaceOnce(code, "  Get,\n  Post,", "  ForbiddenException,\n  Get,\n  Headers,\n  Post,");
    return replaceOnce(code, "  @Get('providers')", `  @Post('local')
  async signInLocal(
    @Headers('origin') origin: string | undefined,
    @Headers('x-hoppscotch-local') local: string | undefined,
    @Res() response: Response,
  ) {
    if (
      !process.env.ACDE_APP_SOCKETS ||
      local !== '1' ||
      (origin && origin !== this.configService.get('VITE_BASE_URL'))
    ) throw new ForbiddenException();
    const tokens = await this.authService.signInLocal();
    if (E.isLeft(tokens)) throwHTTPErr(tokens.left);
    authCookieHandler(response, tokens.right, false, null, this.configService);
  }

  @Get('providers')`);
  });

  const loginMethod = `
const localLoginError = ref("")
const localLoginPending = ref(false)
async function signInLocal() {
  localLoginPending.value = true
  localLoginError.value = ""
  try {
    const result = await fetch("/backend/v1/auth/local", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-Hoppscotch-Local": "1" },
    })
    if (!result.ok) throw new Error("Local sign-in failed")
    window.location.reload()
  } catch {
    localLoginError.value = "Local sign-in failed. Please try again."
  } finally {
    localLoginPending.value = false
  }
}
`;
  const button = `          <button
            type="button"
            class="rounded border border-divider px-3 py-2 text-left"
            :disabled="localLoginPending"
            @click="signInLocal"
          >Sign in locally</button>
          <p v-if="localLoginError" role="alert">{{ localLoginError }}</p>
`;
  for (const [path, marker] of [
    [
      "packages/hoppscotch-common/src/components/firebase/Login.vue",
      '          <HoppSmartItem\n            v-for="provider in allowedAuthProviders"',
    ],
    [
      "packages/hoppscotch-sh-admin/src/components/app/Login.vue",
      '        <HoppSmartItem\n          v-if="allowedAuthProviders.includes(\'GITHUB\')"',
    ],
  ]) {
    await edit(path, (code) => {
      code = replaceOnce(code, marker, button + marker);
      return replaceOnce(code, "</script>", loginMethod + "</script>");
    });
  }
}

function replaceOnce(source: string, before: string, after: string) {
  if (source.includes(after)) return source;
  const first = source.indexOf(before);
  if (first === -1 || source.indexOf(before, first + before.length) !== -1) {
    throw new Error(`Unexpected pinned upstream source near ${JSON.stringify(before)}`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}
