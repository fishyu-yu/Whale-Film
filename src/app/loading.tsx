import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-6 px-4 py-8 md:px-8">
      <Skeleton className="h-[40vh] w-full rounded-xl" />
      <div className="flex gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="aspect-[2/3] w-36 shrink-0" />
        ))}
      </div>
    </div>
  );
}
