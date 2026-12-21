import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from '../../localization/index.js';

const ERROR_KEYS = {
  GENERIC: 'generic',
  ACCOUNT_ERROR: 'generic',
  PERMISSION_DENIED: 'permissionDenied',
  LOGIN_CANCELLED: 'cancelled',
  LOGIN_DENIED: 'denied',
  LOGIN_TIMEOUT: 'timeout',
  LOGIN_FAILED: 'loginFailed',
  LOGIN_IN_PROGRESS: 'inProgress',
  ALREADY_CONNECTED: 'alreadyConnected',
  NOT_CONNECTED: 'notConnected',
  NETWORK_ERROR: 'network',
  SERVER_ERROR: 'network',
  RATE_LIMITED: 'rateLimited',
  ACCOUNT_SUSPENDED: 'suspended',
  MFA_REQUIRED: 'mfaRequired',
  DEVICE_REVOKED: 'deviceRevoked',
  DEVICE_LIMIT_REACHED: 'deviceLimitReached',
  REFRESH_EXPIRED: 'refreshExpired',
  SESSION_REUSED: 'sessionReused',
  SESSION_REVOKED: 'sessionRevoked',
  REAUTH_REQUIRED: 'sessionRevoked',
  CLIENT_REJECTED: 'clientRejected',
  APP_OUTDATED: 'appOutdated',
  FEATURE_DISABLED: 'featureDisabled',
  BROWSER_UNAVAILABLE: 'browserUnavailable',
  BROWSER_OPEN_FAILED: 'browserOpenFailed',
  INVALID_WEBSITE_URL: 'invalidWebsite',
  VAULT_UNAVAILABLE: 'storageUnavailable',
  VAULT_CORRUPT: 'storageCorrupt',
  VAULT_READ_FAILED: 'storageUnavailable',
  VAULT_WRITE_FAILED: 'storageUnavailable',
  VAULT_DELETE_FAILED: 'storageUnavailable',
  INVALID_TOKEN_RESPONSE: 'invalidResponse',
  INVALID_RESPONSE: 'invalidResponse',
};

const AccountSettings = () => {
  const { t, locale, formatDateTime } = useTranslation();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null);
  const [errorCode, setErrorCode] = useState(null);
  const [noticeKey, setNoticeKey] = useState(null);

  const loadStatus = useCallback(async () => {
    if (!window.accountAPI?.status) {
      setStatus(null);
      setErrorCode('ACCOUNT_UNAVAILABLE');
      setLoading(false);
      return;
    }
    try {
      const result = await window.accountAPI.status();
      if (result?.ok && result.status) {
        setStatus(result.status);
        if (result.status.errorCode) {
          setErrorCode(result.status.errorCode);
        }
      } else {
        setErrorCode(result?.error?.code || 'ACCOUNT_ERROR');
      }
    } catch (err) {
      setErrorCode('ACCOUNT_ERROR');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const runAction = useCallback(async (action, method) => {
    if (!window.accountAPI?.[method] || busy) return;
    setBusy(action);
    setErrorCode(null);
    setNoticeKey(null);
    try {
      const result = await window.accountAPI[method]();
      if (result?.ok && result.status) {
        setStatus(result.status);
        if (result.status.errorCode) {
          setErrorCode(result.status.errorCode);
        }
        // Lokal wurde getrennt, aber der Server hat den Widerruf nicht
        // bestätigt: Der Nutzer muss wissen, dass die Sitzung dort noch
        // bestehen kann, und sie in der Weboberfläche prüfen.
        if (action === 'disconnect' && result.status.remoteRevoked === false) {
          setNoticeKey('settings.account.remoteRevokeFailed');
        }
      } else {
        setErrorCode(result?.error?.code || 'ACCOUNT_ERROR');
        await loadStatus();
      }
    } catch (err) {
      setErrorCode('ACCOUNT_ERROR');
    } finally {
      setBusy(null);
    }
  }, [busy, loadStatus]);

  const handleCancel = useCallback(async () => {
    try {
      await window.accountAPI?.cancel?.();
    } catch (err) {
      // Abbruch ist unkritisch; der Verbindungsversuch endet eigenständig.
    }
  }, []);

  const errorText = useCallback((code) => {
    const key = ERROR_KEYS[code] || 'generic';
    return t(`settings.account.errors.${key}`);
  }, [t]);

  const formatDate = useCallback((value) => {
    if (!value) return '–';
    try {
      if (typeof formatDateTime === 'function') {
        return formatDateTime(value);
      }
      return new Date(value).toLocaleString(locale);
    } catch (err) {
      return value;
    }
  }, [formatDateTime, locale]);

  const connected = Boolean(status?.connected);
  const account = status?.account || null;
  const device = status?.device || null;
  const isConnecting = busy === 'connect';
  const actionsDisabled = Boolean(busy);

  const infoRow = (label, value) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', padding: '6px 0' }}>
      <span style={{ opacity: 0.75 }}>{label}</span>
      <span style={{ textAlign: 'right', wordBreak: 'break-word' }}>{value}</span>
    </div>
  );

  return (
    <div className="settings-page">
      <div className="settings-page-header">
        <h1>{t('settings.account.title')}</h1>
        <p>{t('settings.account.subtitle')}</p>
      </div>

      <div className="settings-card">
        <div className="settings-card-header">
          <span className="settings-card-title">{t('settings.account.cardTitle')}</span>
        </div>

        <div className="settings-card-info">
          <p>{t('settings.account.description')}</p>
          <p>{t('settings.account.privacyNote')}</p>
        </div>

        {loading && (
          <p role="status">{t('settings.account.loading')}</p>
        )}

        {!loading && status && !status.persistent && (
          <p role="status" style={{ color: '#f59e0b', marginTop: '12px' }}>
            {t('settings.account.sessionOnly')}
          </p>
        )}

        {!loading && status?.storageError && (
          <p role="alert" style={{ color: '#ef4444', marginTop: '12px' }}>
            {t('settings.account.storageProblem')}
          </p>
        )}

        {!loading && noticeKey && (
          <p role="status" style={{ color: '#f59e0b', marginTop: '12px' }}>
            {t(noticeKey)}
          </p>
        )}

        {!loading && (
          <div style={{ marginTop: '16px' }}>
            {connected ? (
              <>
                <div style={{ marginBottom: '12px', fontWeight: 600 }}>
                  {t('settings.account.connected')}
                </div>
                {infoRow(
                  t('settings.account.accountLabel'),
                  account?.displayName || t('settings.account.accountFallback')
                )}
                {account?.role && infoRow(t('settings.account.roleLabel'), account.role)}
                {infoRow(
                  t('settings.account.deviceLabel'),
                  device?.name || t('settings.account.deviceFallback')
                )}
                {device?.platform && infoRow(t('settings.account.platformLabel'), device.platform)}
                {device?.appVersion && infoRow(t('settings.account.versionLabel'), device.appVersion)}
                {infoRow(
                  t('settings.account.linkedAtLabel'),
                  formatDate(status.linkedAt || device?.linkedAt)
                )}
                {device?.lastSeenAt && infoRow(
                  t('settings.account.lastSeenLabel'),
                  formatDate(device.lastSeenAt)
                )}

                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '16px' }}>
                  <button
                    type="button"
                    disabled={actionsDisabled}
                    onClick={() => runAction('refresh', 'refresh')}
                  >
                    {busy === 'refresh'
                      ? t('settings.account.refreshing')
                      : t('settings.account.refresh')}
                  </button>
                  <button
                    type="button"
                    disabled={actionsDisabled}
                    onClick={() => runAction('disconnect', 'disconnect')}
                  >
                    {busy === 'disconnect'
                      ? t('settings.account.disconnecting')
                      : t('settings.account.disconnect')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ marginBottom: '12px' }}>{t('settings.account.notConnected')}</div>
                {isConnecting ? (
                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <span role="status">{t('settings.account.connecting')}</span>
                    <button type="button" onClick={handleCancel}>
                      {t('settings.account.cancel')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={actionsDisabled || !window.accountAPI?.connect}
                    onClick={() => runAction('connect', 'connect')}
                  >
                    {t('settings.account.connect')}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {!loading && errorCode && (
          <p role="alert" style={{ color: '#ef4444', marginTop: '12px' }}>
            {errorText(errorCode)}
          </p>
        )}
      </div>
    </div>
  );
};

export default AccountSettings;
