import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import SettingsSectionCard from '../../common/settings/SettingsSectionCard';
import SaveBar from '../../common/settings/SaveBar';
import ToggleSwitch from '../../common/settings/ToggleSwitch';
import FormField from '../../common/FormField';
import Button from '../../Button';
import { getDefaultSystemPreferences, TIME_ZONE_OPTIONS } from '../../../data/superadmin-settings';
import { apiRequest } from '../../../lib/api';
import { confirmAction } from '../../../lib/swal';
import { validateEmail } from '../../../lib/validation';

// Saved in bb_settings_tbl (GET/PUT /api/admin/settings/system). Maintenance
// Mode blocks reviewees and Review Administrators until it is turned off.
export default function SystemPreferencesSection() {
  const navigate = useNavigate();
  const [prefs, setPrefs] = useState(getDefaultSystemPreferences);
  const [savedPrefs, setSavedPrefs] = useState(null);
  const [timeZones, setTimeZones] = useState(TIME_ZONE_OPTIONS);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest('/admin/settings/system')
      .then((r) => {
        setPrefs(r.preferences);
        setSavedPrefs(r.preferences);
        if (r.timeZones?.length) setTimeZones(r.timeZones);
      })
      .catch((err) => setError(err.message));
  }, []);

  const loading = !savedPrefs && !error;
  const dirty = Boolean(savedPrefs) && JSON.stringify(prefs) !== JSON.stringify(savedPrefs);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setPrefs((p) => ({ ...p, [name]: value }));
    setJustSaved(false);
    setError('');
  };

  const toggleMaintenance = (value) => {
    setPrefs((p) => ({ ...p, maintenanceMode: value }));
    setJustSaved(false);
  };

  const handleSave = async () => {
    if (!prefs.platformName.trim()) return setError('Platform name is required.');
    const emailError = validateEmail(prefs.systemEmail);
    if (emailError) return setError(emailError.replace('Email address', 'System email'));

    const turningOn = prefs.maintenanceMode && !savedPrefs.maintenanceMode;
    const confirmed = await confirmAction(
      turningOn
        ? { title: 'Turn on Maintenance Mode?', text: 'Reviewees and Review Administrators are signed out of BarBuddy and cannot sign in until you turn it off.', confirmText: 'Yes, turn it on' }
        : { title: 'Save system preferences?', confirmText: 'Yes, save' },
    );
    if (!confirmed) return;

    setError('');
    try {
      const result = await apiRequest('/admin/settings/system', { method: 'PUT', body: prefs });
      setPrefs(result.preferences);
      setSavedPrefs(result.preferences);
      setJustSaved(true);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <SettingsSectionCard
      id="system-preferences"
      icon="tune"
      title="System Preferences"
      description="Platform-wide configuration for the BarBuddy system."
    >
      <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '12px' }}>
        General Settings
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '4px 20px', marginBottom: '22px' }}>
        <FormField label="Platform Name" name="platformName" value={prefs.platformName} onChange={handleChange} loading={loading} />
        <FormField label="System Email" type="email" name="systemEmail" value={prefs.systemEmail} onChange={handleChange} loading={loading} />
        <FormField label="Time Zone" type="select" name="timeZone" value={prefs.timeZone} onChange={handleChange} options={timeZones} loading={loading} />
      </div>

      <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '12px' }}>
        Review Settings
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', marginBottom: '22px' }}>
        <ConfigLink
          icon="quiz"
          title="Daily Question Configuration"
          description="Set how many daily questions reviewees get and their time limits (Assessment Settings below)."
          onClick={() => document.getElementById('assessment-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        />
        <ConfigLink
          icon="fact_check"
          title="Verification Configuration"
          description="Set verification deadlines and routing rules for lawyer reviewers."
          onClick={() => navigate('/coming-soon', { state: { title: 'Verification Configuration', description: 'Verification routing and deadline controls will live here.' } })}
        />
      </div>

      <div style={{ fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '12px' }}>
        Maintenance
      </div>
      <div style={{ border: '1px solid var(--card-border)', borderRadius: 'var(--radius-md)', padding: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', marginBottom: '12px' }}>
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--navy)' }}>Maintenance Mode</div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
              Temporarily block reviewee and lawyer sign-in while you make changes.
            </div>
          </div>
          <ToggleSwitch checked={prefs.maintenanceMode} onChange={toggleMaintenance} label="Maintenance Mode" />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text-muted)' }}>
          <span className="material-symbols-outlined" style={{ fontSize: '15px', color: prefs.maintenanceMode ? '#c0392b' : '#2e7d32' }}>
            {prefs.maintenanceMode ? 'warning' : 'check_circle'}
          </span>
          System Status: {prefs.maintenanceMode ? 'Maintenance Mode Active' : 'Operational'}
        </div>
      </div>

      {error && <p role="alert" style={{ color: '#c0392b', fontSize: '13px', margin: '14px 0 0' }}>{error}</p>}
      <SaveBar dirty={dirty} saved={justSaved} onSave={handleSave} />
    </SettingsSectionCard>
  );
}

function ConfigLink({ icon, title, description, onClick }) {
  return (
    <div style={{ border: '1px solid var(--card-border)', borderRadius: 'var(--radius-md)', padding: '16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <span className="material-symbols-outlined" style={{ color: 'var(--gold)', fontSize: '20px' }}>{icon}</span>
      <div>
        <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--navy)', marginBottom: '4px' }}>{title}</div>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{description}</div>
      </div>
      <Button variant="outline" onClick={onClick}>Configure</Button>
    </div>
  );
}
