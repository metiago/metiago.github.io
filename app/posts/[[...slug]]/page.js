import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPostBySlug, getAllPosts } from '../../services/posts.js';
import markdownToHtml from '../../services/markdownToHtml';
import Post from '@/app/components/Post';

export async function generateStaticParams() {
  const posts = (await getAllPosts()).filter((post) => !post.draft);
  return [{ slug: [] }, ...posts.map((post) => ({ slug: [post.slug] }))];
}

export async function generateMetadata({ params }) {
  const { slug } = await params;
  if (!slug?.length) return { title: 'Posts | Just Experiments' };
  if (slug.length !== 1) return {};
  const post = await getPostBySlug(slug[0]);
  if (post.draft) return {};
  return { title: `${post.title} | Just Experiments`, description: post.excerpt };
}

export default async function BlogPost({ params }) {
  const { slug } = await params;
  if (!slug?.length) {
    const hasPosts = (await getAllPosts()).some((post) => !post.draft);
    return (
      <div className="reading-width">
        <h1>Posts</h1>
        <p>{hasPosts ? <>Browse articles on the <Link href="/">homepage</Link>.</> : 'No posts available yet.'}</p>
      </div>
    );
  }
  if (slug.length !== 1) notFound();

  const post = await getPostBySlug(slug[0]);
  if (post.draft) notFound();
  const content = await markdownToHtml(post.content);
  return <Post title={post.title} date={post.date} content={content} category={post.category} author={post.author} />;
}
