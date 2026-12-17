import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import { Component, ReactNode } from 'react';
import Shell from './components/Shell';
import Dashboard from './pages/Dashboard';
import NewJob from './pages/NewJob';
import JobDetail from './pages/JobDetail';
import Hermes from './pages/Hermes';
import PublishQueue from './pages/PublishQueue';
import Setup from './pages/Setup';
import SocialAccounts from './pages/SocialAccounts';
import TeamLibrary from './pages/TeamLibrary';
import TeamSettings from './pages/TeamSettings';
import WatchedChannels from './pages/WatchedChannels';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(err: Error) {
    return { error: err?.message || String(err) };
  }
  componentDidCatch(err: Error) {
    console.error('Render error:', err);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="card p-8 text-[var(--color-danger)] mono text-sm space-y-3">
          <div>Something went wrong rendering this page: {this.state.error}</div>
          <Link to="/" className="btn btn-ghost text-xs">Back to jobs</Link>
        </div>
      );
    }
    return this.props.children;
  }
}

function NotFound() {
  return (
    <div className="card p-10 text-center space-y-4">
      <div className="serif text-3xl">Page not found</div>
      <div className="text-sm text-[var(--color-ink-dim)]">This route doesn't exist in ClipSmith.</div>
      <Link to="/" className="btn btn-primary">Back to jobs</Link>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Shell>
        <ErrorBoundary>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/new" element={<NewJob />} />
            <Route path="/jobs/:id" element={<JobDetail />} />
            <Route path="/social" element={<SocialAccounts />} />
            <Route path="/publish" element={<PublishQueue />} />
            <Route path="/hermes" element={<Hermes />} />
            <Route path="/watched-channels" element={<WatchedChannels />} />
            <Route path="/team" element={<TeamSettings />} />
            <Route path="/library" element={<TeamLibrary />} />
            <Route path="/setup" element={<Setup />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </ErrorBoundary>
      </Shell>
    </BrowserRouter>
  );
}
