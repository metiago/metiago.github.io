import Link from 'next/link';
import Snippets from '../components/Snippets';
import { getAllPosts } from '../services/posts.js';

export const metadata = { title: 'Engineering Notes', description: 'Technical notes and code snippets from Mefor Systems.', alternates: { canonical: '/snippets' }, robots: { index: false, follow: true } };

export default async function SnippetsPage() {
  const posts = (await getAllPosts()).filter(p => !p?.draft);
  return (
    <>
      {posts.length > 0 && (
        <div className="reading-width home-page">
          <header className="page-header">
            <p className="eyebrow">Mefor Systems</p>
            <h1>Engineering Notes</h1>
            <p className="page-lead">Research and prototyping documentation.</p>
          </header>
          <section className="article-list" aria-label="Articles">
            {posts.map((post) => (
              <article key={post.slug} className="article-list-item">
                {post.date && <time className="article-date" dateTime={post.date}>{post.date}</time>}
                <h2><Link href={`/posts/${post.slug}`}>{post.title}</Link></h2>
                {post.excerpt && <p>{post.excerpt}</p>}
              </article>
            ))}
          </section>
        </div>
      )}
      <Snippets isPrimary={posts.length === 0} />
    </>
  );
}
