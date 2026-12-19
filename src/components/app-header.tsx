import { useEffect, useState } from "react";
import type { DecoderStatus } from "@shared/types";
import { cn } from "@/lib/utils";

export type Page = "studio" | "library" | "schedules";

const NAV_ITEMS = [
  { id: "studio" as const, label: "直播台" },
  { id: "library" as const, label: "曲库" },
  { id: "schedules" as const, label: "节目单" },
];

export function AppHeader({ page, onPage }: {
  page: Page;
  onPage: (page: Page) => void;
  decoder: DecoderStatus | null;
}) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <header className="sticky top-0 z-40 border-b border-border/90 bg-background/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-4 px-4 pt-3 sm:px-6 lg:px-8">
        <button onClick={() => onPage("studio")} className="mr-auto rounded-md pb-3 text-left text-lg font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring">
          播放器
        </button>

        <nav className="order-3 flex w-full items-center gap-1 sm:order-none sm:w-auto sm:gap-2" aria-label="主导航">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              onClick={() => onPage(item.id)}
              aria-current={page === item.id ? "page" : undefined}
              className={cn(
                "h-10 flex-1 rounded-t-md border-b-2 border-transparent px-3 text-sm text-muted-foreground outline-none transition hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:flex-none",
                page === item.id && "border-primary font-medium text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <time className="ml-auto pb-3 text-xs tabular-nums text-muted-foreground sm:ml-2" dateTime={now.toISOString()}>
          {now.toLocaleTimeString("zh-CN", { hour12: false })}
        </time>
      </div>
    </header>
  );
}
