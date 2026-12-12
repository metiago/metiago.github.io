"use client"
import { useEffect } from 'react';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import javascript from 'highlight.js/lib/languages/javascript';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import xml from 'highlight.js/lib/languages/xml';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml'
import go from 'highlight.js/lib/languages/go'
import sql from 'highlight.js/lib/languages/sql'

import 'highlight.js/styles/github-dark.css';
import './Post.css'

let mermaidDiagramId = 0;

hljs.registerLanguage('go', go);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('json', json);
hljs.registerLanguage('java', java);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('sql', sql);


const Post = ({ title, date, content, category, author }) => {

    useEffect(() => {
        import("bootstrap/dist/js/bootstrap");
        const contentElement = document.querySelector('.post-page .content');
        if (!contentElement) return;

        const diagramBlocks = Array.from(contentElement.querySelectorAll('pre > code.language-mermaid'));
        const diagrams = diagramBlocks.map((code) => {
            const pre = code.parentElement;
            const container = document.createElement('div');
            container.className = 'mermaid-diagram';
            pre.insertAdjacentElement('afterend', container);
            pre.hidden = true;
            return { code: code.textContent || '', pre, container };
        });

        const blocks = contentElement.querySelectorAll('pre code:not(.language-mermaid)');
        blocks.forEach((block) => {
            hljs.highlightElement(block);
        });

        let disposed = false;
        let renderVersion = 0;
        let mermaid;
        const renderDiagrams = async () => {
            const version = ++renderVersion;
            if (!mermaid) {
                const mermaidPackage = await import('mermaid');
                mermaid = mermaidPackage.default;
            }
            if (disposed || version !== renderVersion) return;

            const theme = document.body.getAttribute('data-bs-theme') === 'dark' ? 'dark' : 'default';
            mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict' });
            await Promise.all(diagrams.map(async ({ code, container }) => {
                const id = `mermaid-diagram-${++mermaidDiagramId}`;
                try {
                    const { svg } = await mermaid.render(id, code);
                    if (!disposed && version === renderVersion) container.innerHTML = svg;
                } catch {
                    if (!disposed && version === renderVersion) {
                        container.textContent = 'This Mermaid diagram could not be rendered.';
                        container.classList.add('mermaid-diagram-error');
                    }
                }
            }));
        };

        const themeObserver = new MutationObserver(renderDiagrams);
        themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-bs-theme'] });
        renderDiagrams();

        return () => {
            disposed = true;
            renderVersion += 1;
            themeObserver.disconnect();
            diagrams.forEach(({ pre, container }) => {
                pre.hidden = false;
                container.remove();
            });
        };
    }, [content])

    return (
        <article className="reading-width post-page">
            <header className="page-header">
                <p className="eyebrow">Just Experiments</p>
                <h1>{title}</h1>
                <div className="post-meta">
                    {date && <time dateTime={date}>{date}</time>}
                    {category && <span>{category}</span>}
                    {author && <span>{author}</span>}
                </div>
            </header>
            <div className="content" dangerouslySetInnerHTML={{ __html: content }} />
        </article>
    );
}

export default Post;
