import type { Metadata } from "next";
import { BrowseView } from "@/components/catalog/browse";

export const metadata: Metadata = { title: "动漫" };

export default function Page({ searchParams }: PageProps<"/anime">) {
  return <BrowseView heading="动漫" action="/anime" base={{ anime: true }} searchParams={searchParams} />;
}
