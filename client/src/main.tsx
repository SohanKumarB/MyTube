import { trpc } from "@/lib/trpc";
import { COOKIE_NAME } from "@shared/const";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import { toast } from "sonner";
import App from "./App";
import "./index.css";

// ---------------------------------------------------------------------------
// Static-deployment detection (e.g. Cloudflare Pages without the Node server).
// We probe a tRPC endpoint: the full server answers with JSON, while a static
// host has no /api routes and its SPA fallback answers with index.html. When
// the fallback is detected we know the backend is absent, so API errors get a
// single friendly notice instead of looking like breakage.
// ---------------------------------------------------------------------------
const staticMode = {
  detected: (window as { __MYTUBE_STATIC__?: boolean }).__MYTUBE_STATIC__ === true,
  noticed: false,
};

fetch("/api/trpc/auth.me", { headers: { accept: "application/json" } })
  .then((res) => res.text())
  .then((body) => {
    if (!body.trimStart().startsWith("{")) {
      staticMode.detected = true;
      (window as { __MYTUBE_STATIC__?: boolean }).__MYTUBE_STATIC__ = true;
    }
  })
  .catch(() => {
    // network failure (e.g. offline); treat as full deployment
  });

const notifyStaticMode = () => {
  if (!staticMode.detected || staticMode.noticed) return;
  staticMode.noticed = true;
  toast.info(
    "Static preview: Study Mode works fully. Server-backed features (feed, uploads, playlists) need the full MyTube server.",
    { duration: 8000 }
  );
};

const queryClient = new QueryClient();

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    console.error("[API Query Error]", error);
    notifyStaticMode();
  }
});

queryClient.getMutationCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    console.error("[API Mutation Error]", error);
    notifyStaticMode();
  }
});

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      headers() {
        try {
          const raw = sessionStorage.getItem("manus-cookie");
          if (raw) {
            const prefix = `${COOKIE_NAME}=`;
            const pair = raw.split(";").find((s) => s.trim().startsWith(prefix));
            const token = pair?.trim().slice(prefix.length);
            if (token) {
              return { Authorization: `Bearer ${token}` };
            }
          }
        } catch {
          // sessionStorage unavailable
        }
        return {};
      },
      fetch(input, init) {
        return globalThis.fetch(input, {
          ...(init ?? {}),
          credentials: "include",
        });
      },
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </trpc.Provider>
);
