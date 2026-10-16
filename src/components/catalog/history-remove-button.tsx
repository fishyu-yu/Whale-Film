"use client";

import { useTransition } from "react";
import { XIcon } from "lucide-react";
import { removeHistoryItem } from "@/app/actions/viewer";
import { Button } from "@/components/ui/button";

export function HistoryRemoveButton({ id }: { id: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="删除记录"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await removeHistoryItem(id);
        })
      }
    >
      <XIcon />
    </Button>
  );
}
