import Topbar from '../components/portal/Topbar';
import Sidebar from '../components/portal/Sidebar';
import Breadcrumb from '../components/common/Breadcrumb';
import SidebarBackdrop from '../components/common/SidebarBackdrop';
import { useRequireSession } from '../lib/session';

export default function PortalLayout({ children }) {
  useRequireSession('reviewee');

  return (
    <div style={{ minHeight: 'var(--vh)', background: 'var(--bg)' }}>
      <Topbar />
      <div className="app-body" style={{ display: 'flex' }}>
        <Sidebar />
        <SidebarBackdrop />
        <main className="app-main" style={{ flex: 1, minWidth: 0, padding: '28px 32px' }}>
          <Breadcrumb portal="reviewee" />
          <div className="page-transition">{children}</div>
        </main>
      </div>
    </div>
  );
}
