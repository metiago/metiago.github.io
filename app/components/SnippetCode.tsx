"use client";

import { createElement, useEffect, useState, type ReactNode } from "react";
import { Button } from "react-bootstrap";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import "highlight.js/styles/github-dark.css";

const languages = { bash, css, java, javascript, json, python, sql, typescript, xml };
Object.entries(languages).forEach(([name, definition]) => hljs.registerLanguage(name, definition));

// Convert Highlight.js output into React text nodes. Snippet content is never inserted as HTML.
function highlightedNodes(code: string): { nodes: ReactNode; language: string } {
  const result = hljs.highlightAuto(code, Object.keys(languages));
  if (!result.language || result.relevance < 4) return { nodes: code, language: "Plain text" };
  const parsed = new DOMParser().parseFromString(`<div>${result.value}</div>`, "text/html");
  const convert = (node: ChildNode, key: number): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeName !== "SPAN") return node.textContent;
    const element = node as HTMLElement;
    const className = [...element.classList].filter((name) => /^hljs-[a-z-]+$/.test(name)).join(" ");
    return createElement("span", { className, key }, [...element.childNodes].map(convert));
  };
  return {
    nodes: [...(parsed.body.firstElementChild?.childNodes ?? [])].map(convert),
    language: result.language === "xml" ? "HTML / XML" : result.language,
  };
}

export async function copySnippet(code: string): Promise<void> {
  await navigator.clipboard.writeText(code);
}

export default function SnippetCode({ code }: { code: string }) {
  const [rendered, setRendered] = useState<{ nodes: ReactNode; language: string }>({ nodes: code, language: "Code" });
  const [copyStatus, setCopyStatus] = useState("");

  useEffect(() => {
    setRendered(highlightedNodes(code));
  }, [code]);

  async function handleCopy() {
    try {
      await copySnippet(code);
      setCopyStatus("Copied to clipboard.");
    } catch {
      setCopyStatus("Copy failed. Select the code and copy it manually.");
    }
  }

  return (
    <div className="snippet-code-block">
      <div className="snippet-code-header">
        <span className="text-body-secondary small text-capitalize">{rendered.language}</span>
        <Button type="button" variant="outline-secondary" size="sm" onClick={() => void handleCopy()}>
          <i className="bi bi-clipboard me-1" aria-hidden="true" />Copy code
        </Button>
      </div>
      <pre><code>{rendered.nodes}</code></pre>
      <span className="visually-hidden" role="status">{copyStatus}</span>
      {copyStatus && <div className="snippet-copy-status small">{copyStatus}</div>}
    </div>
  );
}
