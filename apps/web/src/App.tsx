import { Link, Route, Routes, useParams } from 'react-router';
import { PageHeading } from './PageHeading.js';
import { PlayerPage } from './PlayerPage.js';
import { SearchPage } from './SearchPage.js';

export function App() {
  return (
    <>
      <header className="site-header">
        <Link to="/" className="site-name">
          Deadlock Tracker
        </Link>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<SearchPage />} />
          <Route path="/players/:accountId" element={<PlayerRoute />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <footer>Data from the community-run Deadlock API. Not endorsed by Valve.</footer>
    </>
  );
}

function PlayerRoute() {
  const { accountId = '' } = useParams();
  // The key starts a fresh page for each player, so nothing carries over.
  return <PlayerPage key={accountId} accountId={accountId} />;
}

function NotFound() {
  return (
    <>
      <PageHeading title="Page not found">Page not found</PageHeading>
      <p>
        <Link to="/">Find a player</Link>
      </p>
    </>
  );
}
