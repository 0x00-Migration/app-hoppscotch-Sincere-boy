import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

const limit = 16 * 1024 * 1024;
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const transportHeaders = new Set([
  "connection", "content-length", "host", "keep-alive", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

type ProxyRequest = {
  url?: string;
  method?: string;
  headers?: Record<string, string | string[]>;
  params?: Record<string, string | string[]>;
  data?: string | null;
  auth?: { username: string; password: string };
};

export async function proxyRequest(request: IncomingMessage, response: ServerResponse) {
  try {
    const sockets = process.env.ACDE_APP_SOCKETS;
    const origin = process.env.VITE_BASE_URL;
    if (!sockets || (request.headers.origin && request.headers.origin !== origin)) {
      return send(response, 403, { success: false });
    }

    const contentType = request.headers["content-type"] ?? "";
    const isMultipart = contentType.startsWith("multipart/form-data;");
    if (!isMultipart && !/^application\/json(?:;|$)/i.test(contentType)) {
      return send(response, 415, { success: false });
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) return send(response, 413, { success: false });
      chunks.push(bytes);
    }
    const raw = Buffer.concat(chunks);
    let form: FormData | undefined;
    let input: ProxyRequest;
    try {
      if (isMultipart) {
        const key = request.headers["multipart-part-key"];
        if (typeof key !== "string" || !key.startsWith("proxyRequestData-")) {
          return send(response, 400, { success: false });
        }
        form = await new Response(raw, { headers: { "Content-Type": contentType } }).formData();
        const metadata = form.get(key);
        if (typeof metadata !== "string") return send(response, 400, { success: false });
        input = JSON.parse(metadata);
        form.delete(key);
      } else {
        input = JSON.parse(raw.toString("utf8"));
      }
    } catch {
      return send(response, 400, { success: false });
    }
    if (!input || typeof input.url !== "string" || typeof input.method !== "string") {
      return send(response, 400, { success: false });
    }
    const method = input.method.toUpperCase();
    if (!methods.has(method)) return send(response, 405, { success: false });

    let url: URL;
    try {
      url = new URL(input.url, origin);
    } catch {
      return send(response, 400, { success: false });
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return send(response, 400, { success: false });
    }
    const localMock = url.origin === origin;
    if (localMock && !url.pathname.startsWith("/backend/mock/")) {
      return send(response, 403, { success: false });
    }

    for (const [key, values] of Object.entries(input.params ?? {})) {
      for (const value of Array.isArray(values) ? values : [values]) {
        url.searchParams.append(key, value);
      }
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(input.headers ?? {})) {
      if (transportHeaders.has(name.toLowerCase())) continue;
      for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value);
    }
    if (form) headers.delete("content-type");
    if (input.auth && !headers.has("authorization")) {
      const credentials = Buffer.from(`${input.auth.username}:${input.auth.password}`).toString("base64");
      headers.set("authorization", `Basic ${credentials}`);
    }

    const options: RequestInit & { unix?: string } = {
      method,
      headers,
      signal: AbortSignal.timeout(30_000),
      redirect: "manual",
    };
    if (localMock) options.unix = join(sockets, `${process.env.PORT || 3000}.sock`);
    if (method !== "GET" && method !== "HEAD") {
      options.body = form ?? (typeof input.data === "string" ? input.data : undefined);
    }
    const upstream = await fetch(url, options);
    const bytes: Buffer[] = [];
    let received = 0;
    const reader = upstream.body?.getReader();
    while (reader) {
      const { done, value: part } = await reader.read();
      if (done) break;
      received += part.length;
      if (received > limit) {
        await reader.cancel();
        return send(response, 502, { success: false });
      }
      bytes.push(Buffer.from(part));
    }
    return send(response, 200, {
      success: true,
      status: upstream.status,
      statusText: upstream.statusText,
      headers: Object.fromEntries(upstream.headers),
      isBinary: true,
      data: Buffer.concat(bytes).toString("base64"),
    });
  } catch {
    return send(response, 502, { success: false });
  }
}

function send(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}
