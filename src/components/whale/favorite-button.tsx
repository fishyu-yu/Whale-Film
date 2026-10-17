"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toggleFavorite } from "@/app/actions/viewer";
import { useToast } from "./toast";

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
  const toast = useToast();
  const [pending, start] = useTransition();
  const [fav, setFav] = useOptimistic(initial);

  return (
    <button
      type="button"
      className="btn btn-info"
      aria-pressed={fav}
      disabled={pending}
      onClick={() => {
        if (!signedIn) {
          router.push(`/login?next=${encodeURIComponent(window.location.pathname)}`);
          return;
        }
        start(async () => {
          setFav(!fav);
          const res = await toggleFavorite(titleId);
          if (!res.ok) toast(res.error ?? "操作失败");
          else toast(res.favorite ? "已加入收藏" : "已取消收藏");
        });
      }}
    >
      <span className="material-icons-round" aria-hidden="true">
        {fav ? "favorite" : "favorite_border"}
      </span>
      {fav ? "已收藏" : "收藏"}
    </button>
  );
}
