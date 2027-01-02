import { getDb } from "../db/client";
import { deliverDueEvents } from "./delivery";

export async function deliverDueSimulatorEvents(): Promise<{ delivered: number }> {
  return deliverDueEvents({ db: getDb() });
}

export function scheduleImmediateDelivery(): void {
  const run = () => {
    void deliverDueSimulatorEvents().catch(() => undefined);
  };

  void import("next/server")
    .then((nextServer) => {
      if (typeof nextServer.after === "function") {
        nextServer.after(run);
      }
    })
    .catch(() => undefined);
}
