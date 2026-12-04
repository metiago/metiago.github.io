"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { Alert, Button } from "react-bootstrap";
import SnippetCode from "../../components/SnippetCode";
import { getSupabaseClient } from "../../lib/supabase";
import { createAttachmentDownloadUrl, formatFileSize } from "../../services/attachments";
import type { Attachment, Snippet } from "../../types/snippets";

const supabase = getSupabaseClient();
const formatDate = (value: string) => new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric" }).format(new Date(value));

export default function SnippetDetails() {
  const snippetId = useSearchParams().get("snippetId");
  const [snippet, setSnippet] = useState<Snippet | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authRevision, setAuthRevision] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const currentUserId = useRef<string | null>(null);
  const authGeneration = useRef(0);
  const authEventSeen = useRef(false);

  useEffect(() => {
    if (!supabase) { setLoadError("Snippet details are unavailable because Supabase is not configured."); setIsLoading(false); return; }
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active && !authEventSeen.current) { setSession(data.session); setAuthReady(true); }
    }).catch(() => {
      if (active) { setLoadError("Unable to check sign-in status."); setAuthReady(true); }
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      authEventSeen.current = true;
      const nextUserId = nextSession?.user.id ?? null;
      if (currentUserId.current !== nextUserId) {
        authGeneration.current += 1;
        setAuthRevision((current) => current + 1);
        setIsLoading(true);
        setLoadError("");
        setSnippet(null);
        setAttachments([]);
        setDownloadError("");
      }
      currentUserId.current = nextUserId;
      setSession(nextSession);
      setAuthReady(true);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!supabase || !snippetId) {
      setLoadError(!supabase ? "Supabase is not configured." : "This link is missing a snippet ID.");
      setIsLoading(false);
      return;
    }
    let active = true;
    const generation = authGeneration.current;
    async function load() {
      if (!supabase || !snippetId) return;
      setIsLoading(true);
      setLoadError("");
      setSnippet(null);
      setAttachments([]);
      const [snippetResult, attachmentResult] = await Promise.all([
        supabase.from("snippets").select("*").eq("id", snippetId).single(),
        supabase.from("attachments").select("*").eq("snippet_id", snippetId).order("created_at", { ascending: false }),
      ]);
      if (!active || generation !== authGeneration.current) return;
      if (snippetResult.error || !snippetResult.data) setLoadError("Snippet not found or you do not have access to it.");
      else if (attachmentResult.error) setLoadError("Unable to load attachments. Please try again.");
      else { setSnippet(snippetResult.data); setAttachments(attachmentResult.data ?? []); }
      setIsLoading(false);
    }
    void load().catch(() => {
      if (active && generation === authGeneration.current) { setLoadError("Unable to load snippet details. Please try again."); setIsLoading(false); }
    });
    return () => { active = false; };
  }, [authReady, authRevision, snippetId, session?.access_token, reloadKey]);

  async function handleDownload(attachment: Attachment) {
    if (!supabase) return;
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setDownloadingId(attachment.id);
    setDownloadError("");
    try {
      const url = await createAttachmentDownloadUrl(supabase, attachment);
      if (tab) tab.location.href = url;
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch (error) {
      tab?.close();
      setDownloadError(error instanceof Error ? error.message : "Unable to prepare download. Please try again.");
    } finally { setDownloadingId(null); }
  }

  return (
    <article className="snippets-content snippet-details mx-auto" aria-labelledby="snippet-details-heading">
      <Link href="/snippets#snippets" className="snippet-back-link"><i className="bi bi-arrow-left me-2" aria-hidden="true" />Back to snippets</Link>
      {isLoading ? <div className="snippet-list mt-4" role="status" aria-label="Loading snippet details"><div className="snippet-skeleton"><span /><span /></div><span className="visually-hidden">Loading snippet details...</span></div> : loadError ? <Alert variant="danger" role="alert" className="mt-4">{loadError} {supabase && snippetId && <Button variant="outline-danger" size="sm" className="ms-2" onClick={() => setReloadKey((key) => key + 1)}>Retry</Button>}</Alert> : snippet && <>
        <header className="snippet-details-header">
          <h1 id="snippet-details-heading">{snippet.title}</h1>
          <div className="snippet-meta"><time dateTime={snippet.created_at}>Created {formatDate(snippet.created_at)}</time>{snippet.visibility === "private" && <span className="snippet-private"><i className="bi bi-lock-fill" aria-hidden="true" /> Private</span>}</div>
        </header>
        <SnippetCode code={snippet.code} />
        <section className="snippet-details-attachments" aria-labelledby="snippet-attachments-heading">
          <h2 id="snippet-attachments-heading">Attachments</h2>
          {downloadError && <Alert variant="danger" role="alert" dismissible onClose={() => setDownloadError("")}>{downloadError}</Alert>}
          {attachments.length === 0 ? <p className="text-body-secondary">No attachments for this snippet.</p> : <ul className="snippet-attachment-results list-unstyled">
            {attachments.map((attachment) => <li key={attachment.id}>
              <div className="snippet-attachment-name"><i className="bi bi-paperclip" aria-hidden="true" /><div><strong>{attachment.file_name}</strong><small>{formatFileSize(attachment.file_size)} · Uploaded {formatDate(attachment.created_at)}</small></div></div>
              <Button variant="outline-secondary" size="sm" onClick={() => void handleDownload(attachment)} disabled={downloadingId === attachment.id} aria-label={`Download ${attachment.file_name}`}>
                <i className="bi bi-download me-1" aria-hidden="true" />{downloadingId === attachment.id ? "Preparing..." : "Download"}
              </Button>
            </li>)}
          </ul>}
        </section>
      </>}
    </article>
  );
}
