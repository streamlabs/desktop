import React, { useEffect, useState } from 'react';
import { Button, Checkbox, Switch } from 'antd';
import { Services } from 'components-react/service-provider';
import { useRealmObject } from 'components-react/hooks/realm';
import { $t } from 'services/i18n';
import type { IAgentStatus, IConnectResult } from 'services/agent-connect';
import { MCP_URL } from 'services/mcp-runtime';
import { ObsSettingsSection } from './ObsSettings';

/**
 * Settings > AI Agents: turn on the AI agent connection (the MCP server, McpRuntimeService),
 * then connect an AI agent (Hermes) to it with one click (AgentConnectService). This page shows
 * the switch, status, the button and the result.
 */
export function AiAgentsSettings() {
  const { AgentConnectService, McpRuntimeService } = Services;
  const runtime = useRealmObject(McpRuntimeService.state);
  const { enabled } = useRealmObject(McpRuntimeService.persisted);
  const [status, setStatus] = useState<IAgentStatus | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [result, setResult] = useState<IConnectResult | null>(null);
  // Off by default: changing which profile Hermes opens affects the user's own setup.
  const [makeDefault, setMakeDefault] = useState(false);

  async function refresh() {
    setStatus(await AgentConnectService.actions.return.getStatus());
  }

  // Again whenever the connection starts or stops, so the Connect button follows it.
  useEffect(() => {
    refresh();
  }, [runtime.status]);

  async function connect() {
    setConnecting(true);
    setResult(null);
    try {
      setResult(await AgentConnectService.actions.return.connectHermes(makeDefault));
    } catch (e: unknown) {
      setResult({
        ok: false,
        steps: [{ label: $t('Connect Hermes'), ok: false, detail: String(e) }],
      });
    } finally {
      setConnecting(false);
      refresh();
    }
  }

  const check = (ok: boolean | undefined) => (
    <i
      className={ok ? 'fa fa-check-circle' : 'fa fa-times-circle'}
      style={{ color: ok ? 'var(--teal)' : 'var(--red)', marginRight: 8 }}
    />
  );

  return (
    <>
      <ObsSettingsSection title={$t('AI Agents')}>
        <p>
          {$t(
            'Let an AI agent on this computer build and style your scenes, control your webcam effects and watch your stream health. Streamlabs runs the connection locally; nothing leaves this computer.',
          )}
        </p>
        <div style={{ marginBottom: 8 }}>
          <Switch
            checked={enabled}
            onChange={on => McpRuntimeService.actions.setEnabled(on)}
            style={{ marginRight: 8 }}
          />
          {$t('Enable AI agent connection')}
        </div>
        {/* Tighter than the checks below: the off and error messages can wrap. */}
        <div style={{ lineHeight: '22px', minHeight: 28, marginBottom: 16 }}>
          {runtime.status === 'off' && (
            <span style={{ opacity: 0.7 }}>
              {$t(
                'Off. Turning it on downloads the connection (about 1 MB) and runs it on this computer.',
              )}
            </span>
          )}
          {runtime.status === 'starting' && (
            <span>
              <i className="fa fa-spinner fa-pulse" style={{ marginRight: 8 }} />
              {$t('Starting the AI agent connection...')}
            </span>
          )}
          {runtime.status === 'running' && (
            <span>
              {check(true)}
              {`${$t('Agent connection running at')} ${MCP_URL}`}
              {runtime.version && (
                <span style={{ opacity: 0.7 }}>{` (${$t('version')} ${runtime.version})`}</span>
              )}
            </span>
          )}
          {runtime.status === 'error' && (
            <span>
              {check(false)}
              {runtime.error}
              <Button
                size="small"
                style={{ marginLeft: 8 }}
                onClick={() => McpRuntimeService.actions.retry()}
              >
                {$t('Try again')}
              </Button>
            </span>
          )}
        </div>
        {status && (
          <div style={{ lineHeight: '28px', marginBottom: 16 }}>
            <div>
              {check(status.hermesFound)}
              {status.hermesFound ? $t('Hermes is installed') : $t('Hermes is not installed')}
            </div>
            <div>
              {check(!!status.nvidiaPort)}
              {status.nvidiaPort
                ? $t('NVIDIA Broadcast found')
                : $t('NVIDIA Broadcast not found (needed for webcam background effects)')}
            </div>
            <div>
              {check(status.profileExists)}
              {status.profileExists
                ? $t('Hermes has a Streamlabs profile')
                : $t('Hermes is not connected yet')}
            </div>
          </div>
        )}
        <p style={{ opacity: 0.7 }}>
          {$t(
            "Connecting creates a Streamlabs profile in Hermes from the profile you use now (its model and logins), and restarts Hermes' background service, so resend any chat that is in progress.",
          )}
        </p>
        <div style={{ marginBottom: 16 }}>
          <Checkbox
            checked={makeDefault}
            disabled={connecting}
            onChange={e => setMakeDefault(e.target.checked)}
          >
            {$t('Make default profile in Hermes')}
          </Checkbox>
          <div style={{ opacity: 0.7, marginLeft: 24 }}>
            {$t(
              'Leave this off to keep your Hermes setup as it is. You can pick the Streamlabs profile in Hermes when you want it.',
            )}
          </div>
        </div>
        {/* The section has no bottom padding: keep the button and results off its edge. */}
        <div style={{ paddingBottom: 16 }}>
          <Button
            type="primary"
            loading={connecting}
            disabled={
              connecting ||
              runtime.status !== 'running' ||
              !status?.hermesFound ||
              !status?.mcpRunning
            }
            onClick={connect}
          >
            {status?.profileExists ? $t('Reconnect Hermes') : $t('Connect Hermes')}
          </Button>
          {connecting && (
            <p style={{ marginTop: 12 }}>{$t('Setting up Hermes. This takes up to a minute.')}</p>
          )}
          {result && (
            <div style={{ marginTop: 16, lineHeight: '26px' }}>
              {result.steps.map(s => (
                <div key={s.label}>
                  {check(s.ok)}
                  {s.label}
                  {s.detail && <span style={{ opacity: 0.7 }}> ({s.detail})</span>}
                </div>
              ))}
              {result.next && (
                <p style={{ marginTop: 12, fontWeight: 'bold' }}>
                  {result.ok && `${$t('Done.')} `}
                  {result.next}
                </p>
              )}
            </div>
          )}
        </div>
      </ObsSettingsSection>
    </>
  );
}
