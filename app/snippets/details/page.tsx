import { Suspense } from "react";
import SnippetDetails from "./snippet-details";

export const metadata = { title: 'Snippet Details', robots: { index: false, follow: false } };

export default function SnippetDetailsPage() {
  return <Suspense fallback={<p>Loading snippet...</p>}><SnippetDetails /></Suspense>;
}
