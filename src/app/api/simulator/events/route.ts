import { createServices } from "@/infra/container";
import { scheduleImmediateDelivery } from "@/infra/rail-simulator/schedule-delivery";
import { jsonError } from "../../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    const { simulatorService } = createServices();
    const result = await simulatorService.trigger(await request.text());
    scheduleImmediateDelivery();
    return Response.json(result, { status: 200 });
  } catch (error) {
    return jsonError(error);
  }
}

export async function GET(): Promise<Response> {
  try {
    const { simulatorService } = createServices();
    const events = await simulatorService.listEvents();
    return Response.json({
      events: events.map((event) => ({
        ...event,
        deliverAt: event.deliverAt.toISOString(),
        createdAt: event.createdAt.toISOString(),
        deliveries: event.deliveries.map((delivery) => ({
          ...delivery,
          deliveredAt: delivery.deliveredAt.toISOString(),
        })),
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}
