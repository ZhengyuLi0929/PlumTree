import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import superjson from "superjson";
import type { AppRouter } from "../../api/router";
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
        // 时间模拟严格跟随「灰度链接」本身：只有当前 URL 带 ?beta=1 才带 x-tz-sim 头。
        // （不能看 sessionStorage——同一标签页里它不会随登出/换链接消失，会把模拟状态
        //  泄漏到正式链接。）/me 内部各 tab 跳转都会保留 ?beta=1，灰度会话不受影响；
        // 正式链接（无 beta 参数或 ?beta=0）一律不带这个头，服务端把 sim_date 当不存在。
        const sim = new URLSearchParams(window.location.search).get("beta") === "1" || import.meta.env.DEV;
        return {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(sim ? { "x-tz-sim": "1" } : {}),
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
