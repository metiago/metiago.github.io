import Link from 'next/link';
import PageHeader from '../components/PageHeader';
import { getAllPosts } from '../services/posts.js';

export default async function HomePage() {
  const posts = (await getAllPosts()).filter((post) => !post?.draft);

  return (
    <div className="reading-width home-page">
      <PageHeader eyebrow="Just Experiments" title="Articles" lead="Research and prototyping documentation." />
      <section className="article-list" aria-label="Articles">
        {posts.length ? posts.map((post) => (
          <article key={post.slug} className="article-list-item">
            {post.date && <time className="article-date" dateTime={post.date}>{post.date}</time>}
            <h2><Link href={`/posts/${post.slug}`}>{post.title}</Link></h2>
            {post.excerpt && <p>{post.excerpt}</p>}
          </article>
        )) : <p>No posts available yet.</p>}
      </section>
    </div>
  );
}
