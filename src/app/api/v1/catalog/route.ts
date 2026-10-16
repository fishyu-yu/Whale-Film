import { NextResponse } from "next/server";
import { getCatalogJson } from "@/server/catalog";

// Published catalog in the format of the original 映集 catalog.json
// ({ version, curated, items[] }), plus `slug`, `url` and `playable`.
// See docs/frontend.md.
export async function GET() {
  return NextResponse.json(await getCatalogJson(), { headers: { "Cache-Control": "no-store" } });
}
