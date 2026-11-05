import { createRouter, mergeRouters, publicQuery } from "./middleware";
import { responseRouter } from "./responseRouter";
import { simulationRouter } from "./simulationRouter";

function withSimulation() {
  return mergeRouters(responseRouter, simulationRouter);
}
const responses = withSimulation();

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  responses,
});

export type AppRouter = typeof appRouter;
