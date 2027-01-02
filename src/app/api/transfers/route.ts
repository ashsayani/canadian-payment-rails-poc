import { createServices } from "@/infra/container";
import { scheduleImmediateDelivery } from "@/infra/rail-simulator/schedule-delivery";
import { jsonError } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const { transferService } = createServices();
    const result = await transferService.create({
      rawBody: await request.text(),
      idempotencyKey: request.headers.get("idempotency-key"),
    });
    const headers = new Headers();
    if (result.replayed) {
      headers.set("Idempotent-Replayed", "true");
    }
    if (result.httpStatus === 201) {
      scheduleImmediateDelivery();
    }
    return Response.json(result.body, { status: result.httpStatus, headers });
  } catch (error) {
    return jsonError(error);
  }
}
