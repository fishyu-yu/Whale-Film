import { cn } from "@/lib/utils";

// Artwork with a generated fallback. CineFlow does not ship third-party
// posters; when an administrator has not provided licensed artwork, a
// deterministic gradient with the title is rendered instead.

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function gradientFor(seed: string) {
  const h = hash(seed);
  const a = h % 360;
  const b = (a + 40 + ((h >> 9) % 80)) % 360;
  return `linear-gradient(135deg, oklch(0.45 0.13 ${a}) 0%, oklch(0.22 0.08 ${b}) 70%, oklch(0.14 0.02 ${b}) 100%)`;
}

export function Artwork({
  src,
  seed,
  label,
  className,
  variant = "poster",
}: {
  src?: string | null;
  seed: string;
  label: string;
  className?: string;
  variant?: "poster" | "backdrop";
}) {
  return (
    <div
      className={cn(
        "relative overflow-hidden bg-muted",
        variant === "poster" ? "aspect-[2/3]" : "aspect-video",
        className,
      )}
      style={src ? undefined : { backgroundImage: gradientFor(seed) }}
    >
      {src ? (
        // Plain <img> with native lazy loading: artwork URLs are admin-provided
        // and arbitrary, so next/image remote patterns cannot be fixed upfront.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={label} loading="lazy" decoding="async" className="size-full object-cover" />
      ) : (
        <div className="flex size-full items-end p-3">
          <span
            className={cn(
              "font-semibold leading-tight text-white/90 drop-shadow",
              variant === "poster" ? "line-clamp-3 text-base" : "text-2xl",
            )}
          >
            {label}
          </span>
        </div>
      )}
    </div>
  );
}
