"use client";

import { useState, type FormEvent } from "react";
import { getSupabaseClient } from "../lib/supabase";

type FormValues = { name: string; email: string; company: string; subject: string; message: string; website: string };
const initialValues: FormValues = { name: "", email: "", company: "", subject: "", message: "", website: "" };
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ContactForm() {
  const [values, setValues] = useState<FormValues>(initialValues);
  const [errors, setErrors] = useState<Partial<Record<keyof FormValues, string>>>({});
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const supabase = getSupabaseClient();

  function update(field: keyof FormValues, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    if (status === "error") setStatus("idle");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "sending") return;
    const nextErrors: Partial<Record<keyof FormValues, string>> = {};
    if (values.name.trim().length < 2) nextErrors.name = "Enter your name.";
    if (!emailPattern.test(values.email.trim())) nextErrors.email = "Enter a valid business email address.";
    if (!values.subject) nextErrors.subject = "Select an inquiry type.";
    if (values.message.trim().length < 20) nextErrors.message = "Tell us a little more about your needs (at least 20 characters).";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    if (!supabase) { setStatus("error"); return; }

    setStatus("sending");
    try {
      const { error } = await supabase.rpc("submit_contact_inquiry", {
        p_name: values.name.trim(),
        p_email: values.email.trim().toLowerCase(),
        p_company: values.company.trim(),
        p_subject: values.subject,
        p_message: values.message.trim(),
        p_website: values.website,
      });
      if (error) throw error;
      setValues(initialValues);
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  }

  return <form className="contact-form" onSubmit={handleSubmit} noValidate>
    <div className="form-grid">
      <div className="field"><label htmlFor="contact-name">Name <span aria-hidden="true">*</span></label><input id="contact-name" name="name" autoComplete="name" value={values.name} onChange={(event) => update("name", event.target.value)} required maxLength={120} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? "name-error" : undefined} />{errors.name && <span id="name-error" className="field-error">{errors.name}</span>}</div>
      <div className="field"><label htmlFor="contact-email">Business email <span aria-hidden="true">*</span></label><input id="contact-email" name="email" type="email" autoComplete="email" value={values.email} onChange={(event) => update("email", event.target.value)} required maxLength={254} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? "email-error" : undefined} />{errors.email && <span id="email-error" className="field-error">{errors.email}</span>}</div>
    </div>
    <div className="form-grid">
      <div className="field"><label htmlFor="contact-company">Company <span className="optional">Optional</span></label><input id="contact-company" name="company" autoComplete="organization" value={values.company} onChange={(event) => update("company", event.target.value)} maxLength={160} /></div>
      <div className="field"><label htmlFor="contact-subject">Inquiry type <span aria-hidden="true">*</span></label><select id="contact-subject" name="subject" value={values.subject} onChange={(event) => update("subject", event.target.value)} required aria-invalid={Boolean(errors.subject)} aria-describedby={errors.subject ? "subject-error" : undefined}><option value="">Select a topic</option><option value="project">Direct project</option><option value="consulting">Engineering support</option><option value="partnership">Consulting partnership</option><option value="other">Other</option></select>{errors.subject && <span id="subject-error" className="field-error">{errors.subject}</span>}</div>
    </div>
    <div className="field"><label htmlFor="contact-message">Message <span aria-hidden="true">*</span></label><textarea id="contact-message" name="message" rows={7} value={values.message} onChange={(event) => update("message", event.target.value)} required minLength={20} maxLength={5000} aria-invalid={Boolean(errors.message)} aria-describedby={errors.message ? "message-error" : undefined} placeholder="Tell us about the system, challenge, or engineering support you need." />{errors.message && <span id="message-error" className="field-error">{errors.message}</span>}</div>
    <div className="honeypot" aria-hidden="true"><label htmlFor="contact-website">Website</label><input id="contact-website" name="website" tabIndex={-1} autoComplete="off" value={values.website} onChange={(event) => update("website", event.target.value)} /></div>
    {status === "sent" && <p className="form-notice form-success" role="status">Your inquiry was received. Thank you for contacting Mefor Systems.</p>}
    {status === "error" && <p className="form-notice form-error" role="alert">We could not send your message. Please try again later.</p>}
    {!supabase && <p className="form-notice form-error" role="status">The contact form is unavailable until the site’s Supabase connection is configured.</p>}
    <button className="button button-primary" type="submit" disabled={status === "sending" || !supabase}>{status === "sending" ? "Sending…" : "Send inquiry"}<span aria-hidden="true">↗</span></button>
  </form>;
}
