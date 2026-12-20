import { SpacesCatalog } from '@/features/spaces/SpacesCatalog';

export default function HomePage() {
  return (
    <main className="page-shell">
      <header className="site-header">
        <a className="brand" href="/" aria-label="EventHall home">
          <span className="brand-mark" aria-hidden="true">E</span>
          <span>EventHall</span>
        </a>
        <span className="header-note">Spaces for meaningful gatherings</span>
      </header>
      <section className="hero" aria-labelledby="page-title">
        <p className="eyebrow">Find your place</p>
        <h1 id="page-title">A room for the moments that matter.</h1>
        <p className="hero-copy">Explore our event spaces. Availability and booking decisions are checked by the EventHall API.</p>
      </section>
      <SpacesCatalog />
      <footer className="site-footer">EventHall · Venue details are subject to confirmation.</footer>
    </main>
  );
}
