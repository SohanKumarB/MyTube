import type { Express } from "express";
import fs from "node:fs";
import type { Server } from "node:http";
import { nanoid } from "nanoid";
import path from "node:path";

export { serveStatic } from "./staticServe";

export async function setupVite(app: Express, server: Server) {
  const { createServer: createViteServer, loadConfigFromFile } = await import("vite");
  const configPath = path.resolve(import.meta.dirname, "../..", "vite.config.ts");

  // Load the Node Vite config without statically bundling vite.config.ts or its
  // dev-only plugins into the production server artifact.
  const previousBuildTarget = process.env.MYTUBE_BUILD_TARGET;
  process.env.MYTUBE_BUILD_TARGET = "node";
  let loadedConfig: Awaited<ReturnType<typeof loadConfigFromFile>> | null = null;
  try {
    loadedConfig = await loadConfigFromFile(
      { command: "serve", mode: process.env.NODE_ENV || "development" },
      configPath
    );
  } finally {
    if (previousBuildTarget === undefined) {
      delete process.env.MYTUBE_BUILD_TARGET;
    } else {
      process.env.MYTUBE_BUILD_TARGET = previousBuildTarget;
    }
  }

  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...(loadedConfig?.config ?? {}),
    configFile: false,
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "../..",
        "client",
        "index.html"
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}
