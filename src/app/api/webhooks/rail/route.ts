import { createServices } from "@/infra/container";
import { verifyRailSignature } from "@/infra/rail-simulator/signature";
import { jsonError } from "../../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const raw = await request.text();
    const secret = process.env.RAIL_WEBHOOK_SECRET ?? "";
    const signatureValid = verifyRailSignature(raw, request.headers.get("x-signature"), secret);
    const { webhookService } = createServices();
    const result = await webhookService.handle({
      rawBody: raw,
      eventId: request.headers.get("x-event-id"),
      signatureValid,
    });
    return Response.json(result.body, { status: result.httpStatus });
  } catch (error) {
    return jsonError(error);
  }
}
