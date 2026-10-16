"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { HeartIcon } from "lucide-react";
import { toast } from "sonner";
import { toggleFavorite } from "@/app/actions/viewer";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function FavoriteButton({
  titleId,
  initial,
  signedIn,
}: {
  titleId: string;
  initial: boolean;
  signedIn: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [fav, setFav] = useOptimistic(initial);

  return (
    <Button
      size="lg"
      variant="secondary"
      disabled={pending}
      aria-pressed={fav}
      onClick={() => {
        if (!signedIn) {
          router.push(`/login?next=${encodeURIComponent(window.location.pathname)}`);
          return;
        }
        start(async () => {
          setFav(!fav);
          const res = await toggleFavorite(titleId);
          if (!res.ok) toast.error(res.error ?? "操作失败");
        });
      }}
    >
      <HeartIcon className={cn(fav && "fill-primary text-primary")} />
      {fav ? "已收藏" : "收藏"}
    </Button>
  );
}
