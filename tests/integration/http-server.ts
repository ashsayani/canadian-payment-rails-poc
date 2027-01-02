import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { GET as cronGet } from "@/app/api/cron/deliver-events/route";
import { GET as simulatorGet, POST as simulatorPost } from "@/app/api/simulator/events/route";
import { POST as webhookPost } from "@/app/api/webhooks/rail/route";

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function toRequest(request: IncomingMessage, body: string, origin: string): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      headers.set(key, value.join(","));
    }
  }
  return new Request(`${origin}${request.url ?? "/"}`, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : body,
  });
}

async function writeResponse(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  response.headers.forEach((value, key) => {
    outgoing.setHeader(key, value);
  });
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

export async function startWebhookTestServer(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server: Server = createServer(async (request, response) => {
    try {
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const body = await readBody(request);
      const webRequest = toRequest(request, body, origin);
      const path = request.url?.split("?")[0] ?? "/";
      let result: Response;
      if (path === "/api/webhooks/rail" && request.method === "POST") {
        result = await webhookPost(webRequest);
      } else if (path === "/api/simulator/events" && request.method === "POST") {
        result = await simulatorPost(webRequest);
      } else if (path === "/api/simulator/events" && request.method === "GET") {
        result = await simulatorGet();
      } else if (path === "/api/cron/deliver-events" && request.method === "GET") {
        result = await cronGet(webRequest);
      } else {
        result = Response.json({ error: { code: "NOT_FOUND", message: "not found" } }, { status: 404 });
      }
      await writeResponse(result, response);
    } catch (error) {
      response.statusCode = 500;
      response.end(error instanceof Error ? error.message : "error");
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("webhook test server failed to bind");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  process.env.WEBHOOK_BASE_URL = origin;
  return {
    origin,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
