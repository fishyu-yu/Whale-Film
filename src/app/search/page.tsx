import type { Metadata } from "next";
import { BrowseView } from "@/components/catalog/browse";

export const metadata: Metadata = { title: "搜索" };

export default function Page({ searchParams }: PageProps<"/search">) {
  return <BrowseView heading="搜索" action="/search" base={{}} searchParams={searchParams} showQuery />;
}
