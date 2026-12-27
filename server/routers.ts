import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import * as db from "./dbCore";
import { adminRouter } from "./routers/adminRouter";
import { aiRouter } from "./routers/aiRouter";
import { authRouter } from "./routers/authRouter";
import { analyticsRouter } from "./routers/analyticsRouter";
import { channelRouter } from "./routers/channelRouter";
import { commentRouter } from "./routers/commentRouter";
import { engagementRouter } from "./routers/engagementRouter";
import { historyRouter } from "./routers/historyRouter";
import { playlistRouter } from "./routers/playlistRouter";
import { reportRouter } from "./routers/reportRouter";
import { subscriptionRouter } from "./routers/subscriptionRouter";
import { transcriptRouter } from "./routers/transcriptRouter";
import { videoRouter } from "./routers/videoRouter";
import { watchLaterRouter } from "./routers/watchLaterRouter";

export const appRouter = router({
  system: systemRouter,
  auth: authRouter,
  admin: adminRouter,
  channel: channelRouter,
  video: videoRouter,
  engagement: engagementRouter,
  comment: commentRouter,
  subscription: subscriptionRouter,
  playlist: playlistRouter,
  watchLater: watchLaterRouter,
  history: historyRouter,
  analytics: analyticsRouter,
  report: reportRouter,
  transcript: transcriptRouter,
  ai: aiRouter,
  categories: router({
    list: publicProcedure.query(async () => db.listCategories()),
  }),
});

export type AppRouter = typeof appRouter;
