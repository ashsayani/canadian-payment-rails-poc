import { DomainError } from "@/domain/errors";

export function jsonError(error: unknown): Response {
  if (error instanceof DomainError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.httpStatus },
    );
  }

  const message = error instanceof Error ? error.message : "Unexpected error";
  return Response.json({ error: { code: "INTERNAL_ERROR", message } }, { status: 500 });
}

export function serializeDate(value: Date): string {
  return value.toISOString();
}
