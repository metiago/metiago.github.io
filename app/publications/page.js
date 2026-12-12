import Link from 'next/link';
import PageHeader from '../components/PageHeader';
import { getAllPosts } from '../services/posts.js';
import FoojayFeedList from '../components/RssFeed'

export default async function HomePage() {
  const posts = (await getAllPosts()).filter((post) => !post?.draft);

  return (
    <div className="reading-width home-page">
      <PageHeader eyebrow="Just Experiments" title="Publications" lead="Research and prototyping documentation." />
      <section className="article-list" aria-label="Articles">
      <FoojayFeedList />
      </section>
    </div>
  );
}
