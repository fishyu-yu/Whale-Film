import type { Metadata } from "next";
import { BrowseView } from "@/components/catalog/browse";

export const metadata: Metadata = { title: "电影" };

export default function Page({ searchParams }: PageProps<"/movies">) {
  return <BrowseView heading="电影" action="/movies" base={{ type: "MOVIE" }} searchParams={searchParams} />;
}
