import { useState } from 'react';
import PortalHome from './pages/PortalHome.jsx';
import MemberDirectory from './pages/MemberDirectory.jsx';
import OpsConsole from './pages/OpsConsole.jsx';
import Sovereignty from './pages/Sovereignty.jsx';

const TABS = [
  { id: 'portal', label: 'Portal' },
  { id: 'directory', label: 'Directory' },
  { id: 'ops', label: 'Ops Console' },
  { id: 'sovereignty', label: 'Sovereignty' },
];

export function App() {
  const [activeTab, setActiveTab] = useState('portal');

  return (
    <div
      className="ph-app"
      style={{ background: 'var(--ph-surface)', color: 'var(--ph-ink)' }}
    >
      <header className="ph-header">
        <div className="ph-header-inner">
          <a
            className="ph-brand"
            href="#portal"
            onClick={(event) => {
              event.preventDefault();
              setActiveTab('portal');
            }}
          >
            <span className="ph-brand-mark" aria-hidden="true">
              P
            </span>
            <span>Commons</span>
          </a>
          <div className="ph-tabs" role="tablist" aria-label="Portal sections">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`ph-tab-${tab.id}`}
                aria-selected={activeTab === tab.id}
                aria-controls={`ph-panel-${tab.id}`}
                className="ph-tab"
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="ph-main">
        <div
          id="ph-panel-portal"
          role="tabpanel"
          aria-labelledby="ph-tab-portal"
          hidden={activeTab !== 'portal'}
        >
          {activeTab === 'portal' ? <PortalHome /> : null}
        </div>
        <div
          id="ph-panel-directory"
          role="tabpanel"
          aria-labelledby="ph-tab-directory"
          hidden={activeTab !== 'directory'}
        >
          {activeTab === 'directory' ? <MemberDirectory /> : null}
        </div>
        <div
          id="ph-panel-ops"
          role="tabpanel"
          aria-labelledby="ph-tab-ops"
          hidden={activeTab !== 'ops'}
        >
          {activeTab === 'ops' ? <OpsConsole /> : null}
        </div>
        <div
          id="ph-panel-sovereignty"
          role="tabpanel"
          aria-labelledby="ph-tab-sovereignty"
          hidden={activeTab !== 'sovereignty'}
        >
          {activeTab === 'sovereignty' ? <Sovereignty /> : null}
        </div>
      </main>

      <footer className="ph-footer">Commons · AGPL-3.0-or-later</footer>
    </div>
  );
}

export default App;
