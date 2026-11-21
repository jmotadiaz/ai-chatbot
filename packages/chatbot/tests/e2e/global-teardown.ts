import { stopMockGateway } from "../mocks/gateway/server";
import { stopWorkerScenarioServer } from "../mocks/worker/server";

async function globalTeardown() {
  // Both doubles belong to this process (the global setup started them): shut
  // them down here.
  await stopWorkerScenarioServer();
  await stopMockGateway();
}

export default globalTeardown;
