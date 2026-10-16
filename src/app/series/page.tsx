import type { Metadata } from "next";
import { BrowseView } from "@/components/catalog/browse";

export const metadata: Metadata = { title: "剧集" };

export default function Page({ searchParams }: PageProps<"/series">) {
  return <BrowseView heading="剧集" action="/series" base={{ type: "SERIES" }} searchParams={searchParams} />;
}
