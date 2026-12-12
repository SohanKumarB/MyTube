import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import * as db from "./db";
import { authRouter } from "./routers/authRouter";
import { channelRouter } from "./routers/channelRouter";
import { videoRouter } from "./routers/videoRouter";

export const appRouter = router({
  system: systemRouter,
  auth: authRouter,
  channel: channelRouter,
  video: videoRouter,
  categories: router({
    list: publicProcedure.query(async () => db.listCategories()),
  }),
});

export type AppRouter = typeof appRouter;
