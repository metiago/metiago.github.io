import Parser from 'rss-parser';

type FeedItem = {
  title: string;
  link: string;
  pubDate: string;
  contentSnippet?: string;
  guid: string;
};

async function getFoojayPosts(): Promise<FeedItem[]> {
  const parser = new Parser();

  const response = await fetch('https://foojay.io/today/author/tiago-souza/index.xml', {
    next: { revalidate: 3600 },
  });

  const xml = await response.text();
  const feed = await parser.parseString(xml);
  console.log(feed)

  return feed.items as FeedItem[];
}

export default async function FoojayFeedList() {

  const posts = await getFoojayPosts();

  return (

    <>
      {posts.map((post) => (
        <article key={post.guid} className="article-list-item">
          <a href={post.link} target="_blank" rel="noopener noreferrer">
            <h3>{post.title}</h3>
          </a>
          <small>
            {new Date(post.pubDate).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
            })}
          </small>
          {post.contentSnippet && <p>{post.contentSnippet}</p>}
        </article>
      ))}

    </>
  );
}
