import EditorLogin from './EditorLogin';

export const metadata = {
  title: 'Editor Access',
  description: 'Sign in to manage Mefor Systems engineering notes.',
  alternates: { canonical: '/editor' },
  robots: { index: false, follow: false },
};

export default function EditorPage() {
  return (
    <div className="editor-page">
      <header className="page-header">
        <p className="eyebrow">Mefor Systems</p>
        <h1>Editor access</h1>
        <p className="page-lead">Sign in to manage engineering notes.</p>
      </header>
      <EditorLogin />
    </div>
  );
}
