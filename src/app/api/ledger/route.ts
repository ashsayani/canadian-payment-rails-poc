import { ValidationFailedError } from "@/domain/errors";
import { createServices } from "@/infra/container";
import { jsonError, serializeDate } from "../http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parsePositiveIntegerLimit(limitParam: string | null): number | undefined {
  if (limitParam === null) {
    return undefined;
  }
  if (!/^[1-9][0-9]*$/.test(limitParam)) {
    throw new ValidationFailedError("limit must be a positive integer");
  }
  return Number(limitParam);
}

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const { queryService } = createServices();
    const transactions = await queryService.listLedger({
      accountId: url.searchParams.get("accountId") ?? undefined,
      transferId: url.searchParams.get("transferId") ?? undefined,
      cursor: url.searchParams.get("cursor") ?? undefined,
      limit: parsePositiveIntegerLimit(url.searchParams.get("limit")),
    });

    return Response.json({
      transactions: transactions.map((transaction) => ({
        id: transaction.id,
        transferId: transaction.transferId,
        kind: transaction.kind,
        description: transaction.description,
        createdAt: serializeDate(transaction.createdAt),
        entries: transaction.entries.map((entry) => ({
          id: entry.id,
          accountId: entry.accountId,
          direction: entry.direction,
          layer: entry.layer,
          amountCents: entry.amountCents,
          currency: entry.currency,
        })),
      })),
    });
  } catch (error) {
    return jsonError(error);
  }
}
