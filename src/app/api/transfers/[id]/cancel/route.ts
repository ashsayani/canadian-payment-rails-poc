import { createServices } from "@/infra/container";
import { jsonError } from "../../../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const { transferService } = createServices();
    const result = await transferService.cancel(id);
    return Response.json(result.body, { status: result.httpStatus });
  } catch (error) {
    return jsonError(error);
  }
}
