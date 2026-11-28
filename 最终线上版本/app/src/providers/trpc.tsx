import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";
import { simulationEnabled } from "@/lib/runtimeEnv";
import type { ReactNode } from "react";

export const trpc = createTRPCReact<AppRouter>();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, retryDelay: 1500, refetchOnWindowFocus: false },
  },
});
const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      headers() {
        const token = sessionStorage.getItem("adminToken");
        // Authorization 留给 staging 的浏览器 Basic Auth，后台令牌使用独立请求头。
        // 时间模拟只在 staging / 本地开发发送；与 beta 的 UI 开关无关。
        // 生产域名即使访问 ?beta=1 也不会发送 x-tz-sim，服务端仍会再次硬拒绝。
        return {
          ...(token ? { "x-tz-admin-token": token } : {}),
          ...(simulationEnabled ? { "x-tz-sim": "1" } : {}),
        };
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

export function TRPCProvider({ children }: { children: ReactNode }) {
  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    </trpc.Provider>
  );
}
