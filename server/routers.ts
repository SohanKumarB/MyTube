import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import * as db from "./db";
import { authRouter } from "./routers/authRouter";
import { channelRouter } from "./routers/channelRouter";
import { commentRouter } from "./routers/commentRouter";
import { engagementRouter } from "./routers/engagementRouter";
import { subscriptionRouter } from "./routers/subscriptionRouter";
import { videoRouter } from "./routers/videoRouter";

export const appRouter = router({
  system: systemRouter,
  auth: authRouter,
  channel: channelRouter,
  video: videoRouter,
  engagement: engagementRouter,
  comment: commentRouter,
  subscription: subscriptionRouter,
  categories: router({
    list: publicProcedure.query(async () => db.listCategories()),
  }),
});

export type AppRouter = typeof appRouter;
