import { createServices } from "@/infra/container";
import { jsonError } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    const { queryService } = createServices();
    const accounts = await queryService.listCustomerAccounts();
    return Response.json({ accounts });
  } catch (error) {
    return jsonError(error);
  }
}
