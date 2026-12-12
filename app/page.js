import Link from 'next/link';
import Snippets from './components/Snippets';
import PageHeader from './components/PageHeader';
import { getAllPosts } from './services/posts.js';

export default async function Home() {
  const posts = (await getAllPosts()).filter(p => !p?.draft);
  return (
    <>
      {posts.length > 0 && (
        <div className="reading-width home-page">
          <PageHeader eyebrow="Just Experiments" title="References" lead="Research and prototyping documentation." />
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
