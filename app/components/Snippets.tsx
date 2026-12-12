"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import type { Session } from "@supabase/supabase-js";
import { Alert, Button, Dropdown, Form, Modal, Spinner, Toast, ToastContainer } from "react-bootstrap";
import AttachmentPicker from "./AttachmentPicker";
import PageHeader from "./PageHeader";
import SnippetCode, { copySnippet } from "./SnippetCode";
import { getSupabaseClient } from "../lib/supabase";
import { ATTACHMENT_BUCKET, uploadAttachment, validateAttachment } from "../services/attachments";
import type { PendingAttachment, Snippet } from "../types/snippets";

const supabase = getSupabaseClient();
const emptyForm = { title: "", code: "", isPrivate: false };
type EditorForm = typeof emptyForm;
type SortOrder = "newest" | "oldest" | "title-asc" | "title-desc";
type VisibilityFilter = "all" | "public" | "private";

function canManage(snippet: Snippet, session: Session | null): boolean {
  return Boolean(session && (snippet.owner_id === session.user.id || (snippet.owner_id === null && snippet.visibility === "public")));
}

function snippetDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric" }).format(new Date(value));
}

export default function Snippets({ isPrimary = false }: { isPrimary?: boolean }) {
  const Heading = isPrimary ? "h1" : "h2";
  const RowHeading = isPrimary ? "h2" : "h3";
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authRevision, setAuthRevision] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState<VisibilityFilter>("all");
  const [sortOrder, setSortOrder] = useState<SortOrder>("newest");
  const [expandedIds, setExpandedIds] = useState<number[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorForm, setEditorForm] = useState<EditorForm>(emptyForm);
  const [initialEditorForm, setInitialEditorForm] = useState<EditorForm>(emptyForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [files, setFiles] = useState<PendingAttachment[]>([]);
  const [editorError, setEditorError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ title?: string; code?: string }>({});
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Snippet | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [toast, setToast] = useState("");
  const currentUserId = useRef<string | null>(null);
  const authGeneration = useRef(0);
  const authEventSeen = useRef(false);
  const editorReturnFocus = useRef<HTMLElement | null>(null);
  const deleteReturnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!supabase) {
      setLoadError("Snippets are unavailable because Supabase is not configured.");
      setIsLoading(false);
      return;
    }
    let active = true;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setLoadError("Unable to check sign-in status. Try reloading the page.");
      if (!authEventSeen.current) { setSession(data.session); setAuthReady(true); }
    }).catch(() => {
      if (active) { setLoadError("Unable to check sign-in status. Try reloading the page."); setAuthReady(true); }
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
        setSnippets([]);
        setExpandedIds([]);
        setQuery("");
        setVisibility("all");
        setEditorOpen(false);
        setEditorForm(emptyForm);
        setInitialEditorForm(emptyForm);
        setEditingId(null);
        setFiles([]);
        setEditorError("");
        setFileErrors([]);
        setDeleteTarget(null);
        setToast("");
        setActionError("");
      }
      currentUserId.current = nextUserId;
      setSession(nextSession);
      setAuthReady(true);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!supabase || !authReady) return;
    let active = true;
    const generation = authGeneration.current;
    async function load() {
      if (!supabase) return;
      setIsLoading(true);
      setLoadError("");
      const { data, error } = await supabase.from("snippets").select("*");
      if (!active || generation !== authGeneration.current) return;
      if (error) { setSnippets([]); setLoadError("Unable to load snippets. Please try again."); }
      else setSnippets(data ?? []);
      setIsLoading(false);
    }
    void load().catch(() => {
      if (active && generation === authGeneration.current) {
        setSnippets([]);
        setLoadError("Unable to load snippets. Please try again.");
        setIsLoading(false);
      }
    });
    return () => { active = false; };
  }, [authReady, session?.access_token, authRevision, reloadKey]);

  const hasPrivate = Boolean(session && snippets.some((snippet) => snippet.visibility === "private"));
  const displayed = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return snippets
      .filter((snippet) => (!term || snippet.title.toLocaleLowerCase().includes(term) || snippet.code.toLocaleLowerCase().includes(term)) &&
        (visibility === "all" || snippet.visibility === visibility))
      .sort((a, b) => {
        if (sortOrder === "title-asc") return a.title.localeCompare(b.title) || a.id - b.id;
        if (sortOrder === "title-desc") return b.title.localeCompare(a.title) || a.id - b.id;
        const difference = new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || b.id - a.id;
        return sortOrder === "newest" ? difference : -difference;
      });
  }, [snippets, query, visibility, sortOrder]);

  function openEditor(snippet?: Snippet) {
    if (!session || isSaving || deletingId !== null) return;
    if (snippet && !canManage(snippet, session)) return;
    editorReturnFocus.current = snippet ? document.getElementById(`snippet-actions-${snippet.id}`) : document.activeElement as HTMLElement;
    const nextForm = snippet ? { title: snippet.title, code: snippet.code, isPrivate: snippet.visibility === "private" } : emptyForm;
    setEditorForm(nextForm);
    setInitialEditorForm(nextForm);
    setEditingId(snippet?.id ?? null);
    setFiles([]);
    setEditorError("");
    setFieldErrors({});
    setFileErrors([]);
    setConfirmDiscard(false);
    setEditorOpen(true);
  }

  function closeEditor(force = false) {
    if (isSaving && !force) return;
    if (!force && (editorForm.title !== initialEditorForm.title || editorForm.code !== initialEditorForm.code || editorForm.isPrivate !== initialEditorForm.isPrivate || files.some((file) => file.status !== "uploaded"))) {
      setConfirmDiscard(true);
      return;
    }
    setEditorOpen(false);
    setEditingId(null);
    setEditorForm(emptyForm);
    setInitialEditorForm(emptyForm);
    setFiles([]);
    setFileErrors([]);
    setEditorError("");
    setConfirmDiscard(false);
  }

  function updateEditor(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
    const { name, value } = event.target;
    setEditorForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  }

  function addFiles(selected: File[]) {
    const accepted: PendingAttachment[] = [];
    const errors: string[] = [];
    for (const file of selected) {
      const message = validateAttachment(file);
      if (message) errors.push(message);
      else accepted.push({ id: crypto.randomUUID(), file, progress: 0, status: "queued" });
    }
    setFileErrors(errors);
    setFiles((current) => [...current, ...accepted]);
  }

  function updateFile(id: string, changes: Partial<PendingAttachment>) {
    setFiles((current) => current.map((entry) => entry.id === id ? { ...entry, ...changes } : entry));
  }

  async function saveSnippet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !session || isSaving) return;
    const title = editorForm.title.trim();
    const code = editorForm.code;
    const errors = { title: !title ? "Enter a title." : undefined, code: !code.trim() ? "Enter some code." : undefined };
    setFieldErrors(errors);
    if (errors.title || errors.code) return;
    const pendingFiles = files.filter((entry) => entry.status !== "uploaded");
    const invalidFiles = pendingFiles.map((entry) => validateAttachment(entry.file)).filter((value): value is string => value !== null);
    if (invalidFiles.length) { setFileErrors(invalidFiles); return; }
    setEditorError("");
    setFileErrors([]);
    setIsSaving(true);
    const generation = authGeneration.current;
    const visibility = editorForm.isPrivate ? "private" : "public";
    try {
      let saved: Snippet;
      if (editingId !== null) {
        const { data, error } = await supabase.from("snippets").update({ title, code, visibility,
          ...(visibility === "private" ? { owner_id: session.user.id } : {}),
        }).eq("id", editingId).select("*").single();
        if (error || !data) throw new Error(error?.message || "Unable to update snippet.");
        saved = data;
      } else {
        const { data, error } = await supabase.from("snippets").insert({ title, code, visibility }).select("*").single();
        if (error || !data) throw new Error(error?.message || "Unable to save snippet.");
        saved = data;
      }
      if (generation !== authGeneration.current) return;
      setSnippets((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      setEditingId(saved.id);
      setInitialEditorForm({ title: saved.title, code: saved.code, isPrivate: saved.visibility === "private" });
      const failed: string[] = [];
      for (const entry of pendingFiles) {
        if (generation !== authGeneration.current) return;
        updateFile(entry.id, { status: "uploading", progress: 0, error: undefined });
        try {
          await uploadAttachment(supabase, saved.id, entry.file, (progress) => {
            if (generation === authGeneration.current) updateFile(entry.id, { progress });
          });
          if (generation === authGeneration.current) updateFile(entry.id, { status: "uploaded", progress: 100 });
        } catch (uploadError) {
          const message = uploadError instanceof Error ? uploadError.message : "Upload failed.";
          if (generation === authGeneration.current) updateFile(entry.id, { status: "error", error: message });
          failed.push(`${entry.file.name}: ${message}`);
        }
      }
      if (generation !== authGeneration.current) return;
      if (failed.length) setEditorError(`Snippet saved, but ${failed.length} attachment upload${failed.length === 1 ? "" : "s"} failed. Select Update snippet to retry. ${failed.join(" ")}`);
      else { closeEditor(true); setToast(editingId !== null ? "Snippet updated." : "Snippet created."); }
    } catch (saveError) {
      if (generation === authGeneration.current) setEditorError(saveError instanceof Error ? saveError.message : "Unable to save snippet. Please try again.");
    } finally {
      if (generation === authGeneration.current) setIsSaving(false);
    }
  }

  async function deleteSnippet() {
    if (!supabase || !session || !deleteTarget || !canManage(deleteTarget, session) || deletingId !== null) return;
    const target = deleteTarget;
    const generation = authGeneration.current;
    setDeletingId(target.id);
    setActionError("");
    try {
      const { data: attached, error: listError } = await supabase.from("attachments").select("*").eq("snippet_id", target.id);
      if (listError) throw listError;
      if (attached?.length) {
        const { error: storageError } = await supabase.storage.from(ATTACHMENT_BUCKET).remove(attached.map((item) => item.storage_path));
        if (storageError) throw storageError;
      }
      const { error } = await supabase.from("snippets").delete().eq("id", target.id);
      if (error) throw error;
      if (generation !== authGeneration.current) return;
      setSnippets((current) => current.filter((item) => item.id !== target.id));
      setExpandedIds((current) => current.filter((id) => id !== target.id));
      setDeleteTarget(null);
      setToast("Snippet deleted.");
    } catch (deleteError) {
      if (generation === authGeneration.current) setActionError(deleteError instanceof Error ? deleteError.message : "Unable to delete snippet.");
    } finally {
      if (generation === authGeneration.current) setDeletingId(null);
    }
  }

  async function copyFromRow(snippet: Snippet) {
    try { await copySnippet(snippet.code); setToast(`Copied code from “${snippet.title}”.`); }
    catch { setActionError(`Could not copy “${snippet.title}”. Expand it and select the code manually.`); }
  }

  return (
    <section id="snippets" className={`snippets-content home-snippets mx-auto${isPrimary ? " reading-width" : ""}`} aria-labelledby="snippets-heading">
      {isPrimary ? <PageHeader
          className="snippet-section-header"
          eyebrow="Just Experiments"
          title="Snippets"
          lead="Small pieces of code, kept close at hand."
          headingId="snippets-heading"
          actions={session && <Button type="button" onClick={() => openEditor()} disabled={isSaving || deletingId !== null}>
            <i className="bi bi-plus-lg me-2" aria-hidden="true" />New snippet
          </Button>}
        /> : <header className="snippet-section-header">
          <div>
            <Heading id="snippets-heading">Snippets</Heading>
            <p>Small pieces of code, kept close at hand.</p>
          </div>
          {session && <Button type="button" onClick={() => openEditor()} disabled={isSaving || deletingId !== null}>
            <i className="bi bi-plus-lg me-2" aria-hidden="true" />New snippet
          </Button>}
        </header>}

      <ToastContainer position="top-end" className="position-fixed p-3 snippet-toast">
        <Toast show={Boolean(toast)} onClose={() => setToast("")} delay={4500} autohide>
          <Toast.Body role="status">{toast}</Toast.Body>
        </Toast>
      </ToastContainer>
      {actionError && <Alert variant="danger" dismissible onClose={() => setActionError("")} role="alert">{actionError}</Alert>}
      {loadError ? <Alert variant="danger" role="alert">{loadError} {supabase && <Button variant="outline-danger" size="sm" className="ms-2" onClick={() => setReloadKey((key) => key + 1)}>Retry</Button>}</Alert> : <>
        <div className="snippet-toolbar" role="search" aria-label="Find snippets">
          <div className="snippet-search">
            <i className="bi bi-search" aria-hidden="true" />
            <Form.Control type="search" size="sm" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search titles and code" aria-label="Search titles and code" />
          </div>
          {hasPrivate && <Form.Select size="sm" className="snippet-toolbar-select" value={visibility} onChange={(event) => setVisibility(event.target.value as VisibilityFilter)} aria-label="Filter by visibility">
            <option value="all">All visibility</option><option value="public">Public</option><option value="private">Private</option>
          </Form.Select>}
          <Form.Select size="sm" className="snippet-toolbar-select" value={sortOrder} onChange={(event) => setSortOrder(event.target.value as SortOrder)} aria-label="Sort snippets">
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="title-asc">Title A–Z</option><option value="title-desc">Title Z–A</option>
          </Form.Select>
          {!isLoading && <span className="snippet-count" aria-live="polite">{displayed.length} {displayed.length === 1 ? "snippet" : "snippets"}</span>}
        </div>

        {isLoading ? <div className="snippet-list" role="status" aria-label="Loading snippets">
          {[0, 1, 2].map((item) => <div className="snippet-skeleton" key={item}><span /><span /></div>)}
          <span className="visually-hidden">Loading snippets...</span>
        </div> : snippets.length === 0 ? <div className="snippet-empty">
          <i className="bi bi-braces" aria-hidden="true" />
          <h3>No snippets yet</h3>
          <p>{session ? "Save your first useful bit of code." : "There are no public snippets to show yet."}</p>
          {session && <Button size="sm" onClick={() => openEditor()}>New snippet</Button>}
        </div> : displayed.length === 0 ? <div className="snippet-empty">
          <i className="bi bi-search" aria-hidden="true" />
          <h3>No matches</h3><p>Try another search or visibility filter.</p>
          <Button variant="outline-secondary" size="sm" onClick={() => { setQuery(""); setVisibility("all"); }}>Clear filters</Button>
        </div> : <div className="snippet-list">
          {displayed.map((snippet) => {
            const expanded = expandedIds.includes(snippet.id);
            return <article className="snippet-row" key={snippet.id}>
              <div className="snippet-row-main">
                <div className="snippet-row-text">
                  <RowHeading>{snippet.title}</RowHeading>
                  <div className="snippet-meta">
                    <time dateTime={snippet.created_at}>Created {snippetDate(snippet.created_at)}</time>
                    {snippet.visibility === "private" && <span className="snippet-private"><i className="bi bi-lock-fill" aria-hidden="true" /> Private</span>}
                  </div>
                </div>
                <div className="snippet-row-actions">
                  <Button variant="outline-secondary" size="sm" className="snippet-icon-action" onClick={() => void copyFromRow(snippet)} aria-label={`Copy code from ${snippet.title}`} title="Copy code"><i className="bi bi-clipboard" aria-hidden="true" /></Button>
                  <Button variant="outline-secondary" size="sm" onClick={() => setExpandedIds((current) => expanded ? current.filter((id) => id !== snippet.id) : [...current, snippet.id])} aria-expanded={expanded} aria-controls={`snippet-code-${snippet.id}`}>
                    <i className={`bi ${expanded ? "bi-chevron-up" : "bi-chevron-down"} me-1`} aria-hidden="true" />{expanded ? "Hide" : "Preview"}
                  </Button>
                  <Dropdown align="end">
                    <Dropdown.Toggle id={`snippet-actions-${snippet.id}`} variant="outline-secondary" size="sm" className="snippet-menu-toggle" aria-label={`Actions for ${snippet.title}`}><i className="bi bi-three-dots" aria-hidden="true" /></Dropdown.Toggle>
                    <Dropdown.Menu>
                      <Dropdown.Item as={Link} href={`/snippets/details?snippetId=${encodeURIComponent(snippet.id)}`}><i className="bi bi-paperclip me-2" aria-hidden="true" />Details & attachments</Dropdown.Item>
                      {canManage(snippet, session) && <>
                        <Dropdown.Item onClick={() => openEditor(snippet)} disabled={isSaving || deletingId !== null}><i className="bi bi-pencil me-2" aria-hidden="true" />Edit</Dropdown.Item>
                        <Dropdown.Divider />
                        <Dropdown.Item className="text-danger" onClick={() => { deleteReturnFocus.current = document.getElementById(`snippet-actions-${snippet.id}`); setActionError(""); setDeleteTarget(snippet); }} disabled={isSaving || deletingId !== null}><i className="bi bi-trash me-2" aria-hidden="true" />Delete</Dropdown.Item>
                      </>}
                    </Dropdown.Menu>
                  </Dropdown>
                </div>
              </div>
              <div id={`snippet-code-${snippet.id}`} hidden={!expanded}>{expanded && <SnippetCode code={snippet.code} />}</div>
            </article>;
          })}
        </div>}
      </>}

      <Modal show={editorOpen} onHide={() => closeEditor()} onExited={() => editorReturnFocus.current?.focus()} size="lg" fullscreen="sm-down" centered className="snippet-editor-modal" restoreFocus>
        <Form onSubmit={(event) => void saveSnippet(event)} noValidate>
          <Modal.Header closeButton={!isSaving}><Modal.Title>{editingId !== null ? "Edit snippet" : "New snippet"}</Modal.Title></Modal.Header>
          <Modal.Body>
            {editorError && <Alert variant="danger" role="alert">{editorError}</Alert>}
            {confirmDiscard && <Alert variant="warning" role="alert" className="snippet-discard-prompt">
              <strong>Discard unsaved changes?</strong><p className="mb-2">Changes to this snippet and queued attachments will be lost.</p>
              <div className="d-flex gap-2"><Button type="button" variant="danger" size="sm" onClick={() => closeEditor(true)}>Discard changes</Button><Button type="button" variant="outline-secondary" size="sm" onClick={() => setConfirmDiscard(false)}>Keep editing</Button></div>
            </Alert>}
            <Form.Group className="mb-3" controlId="snippet-title">
              <Form.Label>Title</Form.Label>
              <Form.Control autoFocus name="title" value={editorForm.title} onChange={updateEditor} maxLength={120} placeholder="What does this snippet do?" isInvalid={Boolean(fieldErrors.title)} disabled={isSaving} aria-describedby={fieldErrors.title ? "snippet-title-error" : undefined} />
              {fieldErrors.title && <Form.Control.Feedback type="invalid" id="snippet-title-error">{fieldErrors.title}</Form.Control.Feedback>}
            </Form.Group>
            <Form.Group className="mb-3" controlId="snippet-code">
              <Form.Label>Code</Form.Label>
              <Form.Control as="textarea" className="snippet-editor-code" name="code" value={editorForm.code} onChange={updateEditor} rows={12} placeholder="Paste or write code here" isInvalid={Boolean(fieldErrors.code)} disabled={isSaving} spellCheck={false} aria-describedby={fieldErrors.code ? "snippet-code-error" : undefined} />
              {fieldErrors.code && <Form.Control.Feedback type="invalid" id="snippet-code-error">{fieldErrors.code}</Form.Control.Feedback>}
            </Form.Group>
            <fieldset className="snippet-visibility mb-3"><legend className="form-label">Visibility</legend>
              <Form.Check type="radio" id="snippet-public" name="snippet-visibility" label="Public — anyone can view this snippet" checked={!editorForm.isPrivate} onChange={() => setEditorForm((current) => ({ ...current, isPrivate: false }))} disabled={isSaving} />
              <Form.Check type="radio" id="snippet-private" name="snippet-visibility" label="Private — visible only to you" checked={editorForm.isPrivate} onChange={() => setEditorForm((current) => ({ ...current, isPrivate: true }))} disabled={isSaving} />
            </fieldset>
            <AttachmentPicker files={files} disabled={isSaving} onAdd={addFiles} onRemove={(id) => setFiles((current) => current.filter((entry) => entry.id !== id))} />
            {fileErrors.length > 0 && <Alert variant="danger" role="alert"><ul className="mb-0">{fileErrors.map((message, index) => <li key={`${message}-${index}`}>{message}</li>)}</ul></Alert>}
          </Modal.Body>
          <Modal.Footer>
            <Button type="button" variant="outline-secondary" onClick={() => closeEditor()} disabled={isSaving}>Cancel</Button>
            <Button type="submit" disabled={isSaving || !supabase}>{isSaving ? <><Spinner size="sm" animation="border" className="me-2" />{editingId !== null ? "Updating..." : "Saving..."}</> : editingId !== null ? "Update snippet" : "Save snippet"}</Button>
          </Modal.Footer>
        </Form>
      </Modal>

      <Modal show={Boolean(deleteTarget)} onHide={() => { if (deletingId === null) setDeleteTarget(null); }} onExited={() => deleteReturnFocus.current?.focus()} centered className="snippet-delete-modal" restoreFocus>
        <Modal.Header closeButton={deletingId === null}><Modal.Title>Delete snippet?</Modal.Title></Modal.Header>
        <Modal.Body><p className="mb-0">Delete <strong>{deleteTarget?.title}</strong> and its attachments? This cannot be undone.</p></Modal.Body>
        <Modal.Footer><Button variant="outline-secondary" onClick={() => setDeleteTarget(null)} disabled={deletingId !== null}>Cancel</Button><Button variant="danger" onClick={() => void deleteSnippet()} disabled={deletingId !== null}>{deletingId !== null ? "Deleting..." : "Delete snippet"}</Button></Modal.Footer>
      </Modal>
    </section>
  );
}
