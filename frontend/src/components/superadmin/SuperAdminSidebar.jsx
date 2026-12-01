import { useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { signOut as endCognitoSession } from '../../lib/cognito';
import { useSidebar } from '../../lib/sidebar';
import { confirmAction } from '../../lib/swal';

const NAV_ITEMS = [
  { label: 'Dashboard', icon: 'grid_view', path: '/superadmin' },
  { label: 'User Control', icon: 'group', path: '/superadmin/user-control' },
  { label: 'System Logs', icon: 'terminal', path: '/superadmin/system-logs' },
  { label: 'Announcements', icon: 'campaign', path: '/superadmin/announcements' },
  { label: 'Payment', icon: 'credit_card', path: '/superadmin/payment' },
];

export default function SuperAdminSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isOpen, close } = useSidebar();

  // Close the slide-in menu (small screens) after moving to another page
  useEffect(() => {
    close();
  }, [location.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = async () => {
    if (!(await confirmAction({ title: 'Log out of BarBuddy?', text: 'You can sign back in anytime.', confirmText: 'Yes, log out' }))) return;
    await endCognitoSession();
    localStorage.removeItem('user');
    navigate('/login', { replace: true });
  };

  const isActive = (path) => (path === '/superadmin' ? location.pathname === '/superadmin' : location.pathname.startsWith(path));

  return (
    <aside
      className={`app-sidebar${isOpen ? ' is-open' : ''}`}
      style={{
        width: '240px',
        flexShrink: 0,
        background: '#fff',
        borderRight: '1px solid var(--card-border)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        minHeight: 'calc(var(--vh) - 65px)',
      }}
    >
      <nav style={{ padding: '20px 12px', display: 'grid', gap: '4px' }}>
        {NAV_ITEMS.map((item) => {
          const active = isActive(item.path);
          return (
            <button
              key={item.label}
              onClick={() => navigate(item.path)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px 12px',
                borderRadius: '8px',
                border: 'none',
                background: active ? 'var(--bg)' : 'transparent',
                borderLeft: active ? '3px solid var(--navy)' : '3px solid transparent',
                color: 'var(--navy)',
                fontWeight: active ? 600 : 500,
                fontSize: '14px',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: '19px' }}>{item.icon}</span>
              {item.label}
            </button>
          );
        })}
      </nav>

      <div style={{ padding: '12px', borderTop: '1px solid var(--card-border)', display: 'grid', gap: '4px' }}>
        <button
          onClick={() => navigate('/superadmin/settings')}
          style={{
            ...footerButtonStyle,
            background: isActive('/superadmin/settings') ? 'var(--bg)' : 'transparent',
            borderLeft: isActive('/superadmin/settings') ? '3px solid var(--navy)' : '3px solid transparent',
            fontWeight: isActive('/superadmin/settings') ? 600 : 500,
          }}
        >
          <span className="material-symbols-outlined" style={{ fontSize: '19px' }}>settings</span>
          Settings
        </button>
        <button
          onClick={signOut}
          style={{ ...footerButtonStyle, color: '#c0392b' }}
        >
          <span className="material-symbols-outlined" style={{ fontSize: '19px' }}>logout</span>
          Sign Out
        </button>
      </div>
    </aside>
  );
}

const footerButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: 'none',
  background: 'transparent',
  color: 'var(--navy)',
  fontSize: '14px',
  fontWeight: 500,
  cursor: 'pointer',
  textAlign: 'left',
};
