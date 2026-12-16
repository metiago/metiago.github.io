import PageHeader from '../components/PageHeader';
import FoojayFeedList from '../components/RssFeed';

export default async function HomePage() {
  
  return (
    <div className="reading-width home-page">
      <PageHeader eyebrow="Just Experiments" title="Publications" lead="Research and prototyping documentation." />
      <section className="article-list" aria-label="Articles">
      <FoojayFeedList />
      </section>
    </div>
  );
}
