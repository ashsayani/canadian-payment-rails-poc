import { UnauthorizedCronError } from "@/domain/errors";
import { deliverDueSimulatorEvents } from "@/infra/rail-simulator/schedule-delivery";
import { jsonError } from "../../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorize(request: Request): void {
  const secret = process.env.CRON_SECRET ?? "";
  const header = request.headers.get("authorization") ?? "";
  if (!secret || header !== `Bearer ${secret}`) {
    throw new UnauthorizedCronError();
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    authorize(request);
    const result = await deliverDueSimulatorEvents();
    return Response.json({ ok: true, delivered: result.delivered });
  } catch (error) {
    return jsonError(error);
  }
}
