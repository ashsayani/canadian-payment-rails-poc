export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  if (process.env.SIM_EVENT_POLLER !== "true") {
    return;
  }

  const { deliverDueSimulatorEvents } = await import("./infra/rail-simulator/schedule-delivery");
  const interval = setInterval(() => {
    void deliverDueSimulatorEvents().catch(() => undefined);
  }, 1_000);
  interval.unref?.();
}
