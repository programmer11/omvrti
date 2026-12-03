/**
 * Signal Hub: the 4 categories × 2 signals with connection badges and one-tap actions.
 * Status refreshes every 5s, so an OAuth flow finished in another tab shows up here by itself.
 */
import {
  CATEGORIES, CATEGORY_LABELS, SIGNALS, signalsByCategory,
  type Connection, type SignalDefinition, type SignalType,
} from '@omvrti/shared';
import React, { useState } from 'react';
import { Linking, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { errorText, timeAgo, usePolling } from '../hooks';
import { useSession } from '../session';
import { useTheme, type Theme } from '../theme';
import { Badge, Button, Card, ErrorBanner, Input, Mono } from '../ui';

function statusBadge(c: Connection | undefined, t: Theme) {
  if (!c || c.status === 'disconnected') return <Badge label="Disconnected" color={t.muted} />;
  if (c.status === 'error' || c.lastError) return <Badge label="Action needed" color={t.warning} />;
  return <Badge label={c.demo ? 'Connected · demo' : 'Connected'} color={t.success} />;
}

function openUrl(url: string) {
  if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
  else Linking.openURL(url);
}

export function SignalHubScreen() {
  const t = useTheme();
  const { api } = useSession();
  const { data, error, loading, refresh } = usePolling(() => api.listConnections(), 5000);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const byType = new Map(data?.connections.map((c) => [c.signalType, c]));
  const connectedCount = data?.connections.filter((c) => c.status !== 'disconnected').length ?? 0;

  return (
    <ScrollView
      style={{ backgroundColor: t.bg }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={loading && !data} onRefresh={refresh} />}
    >
      <Text style={[styles.h1, { color: t.text }]}>Signal Hub</Text>
      <Text style={{ color: t.muted, marginBottom: 12 }}>{connectedCount} of 8 signals connected</Text>
      <ErrorBanner message={error ?? actionError} onDismiss={() => setActionError(null)} />
      {notice && (
        <Card style={{ borderColor: t.success }}>
          <Text style={{ color: t.text }} onPress={() => setNotice(null)}>{notice}</Text>
        </Card>
      )}

      {CATEGORIES.map((cat) => (
        <View key={cat} style={{ marginBottom: 8 }}>
          <Text style={[styles.h2, { color: t.muted }]}>{CATEGORY_LABELS[cat].toUpperCase()}</Text>
          <View style={styles.grid}>
            {signalsByCategory(cat).map((def) => (
              <SignalCard
                key={def.type}
                def={def}
                conn={byType.get(def.type)}
                providerReady={data?.providers[def.provider] ?? false}
                onChanged={refresh}
                onError={setActionError}
                onNotice={setNotice}
              />
            ))}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

function SignalCard({
  def, conn, providerReady, onChanged, onError, onNotice,
}: {
  def: SignalDefinition;
  conn?: Connection;
  providerReady: boolean;
  onChanged: () => void;
  onError: (m: string | null) => void;
  onNotice: (m: string | null) => void;
}) {
  const t = useTheme();
  const { api } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [showMailForm, setShowMailForm] = useState(false);
  const [mail, setMail] = useState({ email: '', appPassword: '' });
  const [capture, setCapture] = useState<{ token: string; endpoint: string } | null>(null);
  const connected = conn && conn.status !== 'disconnected';

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    onError(null);
    try {
      await fn();
    } catch (err) {
      onError(`${def.label}: ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const connect = (demo?: boolean) =>
    run('connect', async () => {
      const res = await api.connect(def.type, {
        demo,
        credentials: def.authKind === 'credentials' && !demo ? mail : undefined,
      });
      if (res.mode === 'oauth') {
        openUrl(res.authorizeUrl);
        onNotice(`Finish signing in to ${def.label} in the browser tab that opened. This screen updates automatically.`);
      } else if (res.captureToken) {
        const info = await api.getCaptureToken(def.type as 'siri' | 'android_voice');
        setCapture({ token: info.captureToken, endpoint: info.endpoint });
      }
      setShowMailForm(false);
      onChanged();
    });

  const onConnectPress = () => {
    if (def.authKind === 'credentials' && providerReady) setShowMailForm((v) => !v);
    else connect();
  };

  return (
    <Card style={styles.signalCard}>
      <View style={styles.row}>
        <Text style={styles.icon}>{def.icon}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: t.text }]}>{def.label}</Text>
          {statusBadge(conn, t)}
        </View>
      </View>
      <Text style={[styles.desc, { color: t.muted }]}>{def.description}</Text>

      {connected && (
        <Text style={[styles.meta, { color: t.muted }]}>
          {conn.details.account ? `${conn.details.account} · ` : ''}last capture {timeAgo(conn.lastSyncedAt)}
        </Text>
      )}
      {conn?.lastError ? <Text selectable style={[styles.meta, { color: t.warning }]}>{conn.lastError}</Text> : null}
      {!providerReady && def.authKind === 'oauth' && !connected && (
        <Text style={[styles.meta, { color: t.muted }]}>Server has no {def.provider} credentials: will connect in demo mode.</Text>
      )}

      {showMailForm && !connected && (
        <View style={{ marginTop: 10 }}>
          <Input label="Email (iCloud or Gmail)" value={mail.email} onChangeText={(email) => setMail({ ...mail, email })} keyboardType="email-address" />
          <Input label="App-specific password" value={mail.appPassword} onChangeText={(appPassword) => setMail({ ...mail, appPassword })} secureTextEntry placeholder="iCloud: appleid.apple.com · Gmail: myaccount.google.com/apppasswords" />
          <View style={styles.actions}>
            <Button small title="Connect" onPress={() => connect(false)} loading={busy === 'connect'} />
            <Button small variant="secondary" title="Use demo mode" onPress={() => connect(true)} />
          </View>
        </View>
      )}

      {capture && <CaptureInstructions type={def.type} {...capture} onClose={() => setCapture(null)} />}

      <View style={styles.actions}>
        {!connected ? (
          !showMailForm && <Button small title="Connect" onPress={onConnectPress} loading={busy === 'connect'} testID={`connect-${def.type}`} />
        ) : (
          <>
            <Button
              small
              variant="secondary"
              title="Send test event"
              loading={busy === 'test'}
              onPress={() => run('test', async () => { await api.sendTestEvent(def.type); onNotice(`Test ${def.label} event queued → check the Feed tab.`); })}
            />
            {def.authKind === 'device' && (
              <Button
                small
                variant="secondary"
                title="Setup"
                onPress={() => run('setup', async () => {
                  const info = await api.getCaptureToken(def.type as 'siri' | 'android_voice');
                  setCapture({ token: info.captureToken, endpoint: info.endpoint });
                })}
              />
            )}
            <Button small variant="ghost" title="Disconnect" loading={busy === 'disconnect'} onPress={() => run('disconnect', async () => { await api.disconnect(def.type); setCapture(null); onChanged(); })} />
          </>
        )}
      </View>
    </Card>
  );
}

function CaptureInstructions({ type, token, endpoint, onClose }: { type: SignalType; token: string; endpoint: string; onClose: () => void }) {
  const t = useTheme();
  const curl = `curl -X POST ${endpoint} \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text":"Remember to call Sam"}'`;
  return (
    <View style={[styles.capture, { borderColor: t.border }]}>
      <Text style={{ color: t.text, fontWeight: '600' }}>{SIGNALS[type].label} capture setup</Text>
      {type === 'siri' ? (
        <Text style={[styles.meta, { color: t.muted }]}>
          Shortcuts app → New Shortcut → "Dictate Text" → "Get Contents of URL" (POST, JSON body text = Dictated Text,
          header Authorization = Bearer token below). Name it "Log note to Omvrti" and say "Hey Siri, log note to Omvrti".
        </Text>
      ) : (
        <Text style={[styles.meta, { color: t.muted }]}>
          Use an HTTP automation app (e.g. HTTP Shortcuts / Tasker) triggered by a Google Assistant routine or the share
          sheet: POST JSON {'{"text": "...", "kind": "note" | "call_summary"}'} with the header below.
        </Text>
      )}
      <Mono>{curl}</Mono>
      <Text style={[styles.meta, { color: t.muted }]}>Phones can't reach "localhost": set PUBLIC_URL to an ngrok URL.</Text>
      <Button small variant="ghost" title="Hide" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingBottom: 40, maxWidth: 900, width: '100%', alignSelf: 'center' },
  h1: { fontSize: 26, fontWeight: '800' },
  h2: { fontSize: 12, fontWeight: '700', letterSpacing: 1, marginBottom: 8, marginTop: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  signalCard: { flexGrow: 1, flexBasis: 280, marginBottom: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { fontSize: 28 },
  title: { fontSize: 16, fontWeight: '700', marginBottom: 4 },
  desc: { fontSize: 13, marginTop: 8 },
  meta: { fontSize: 12, marginTop: 6 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  capture: { borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 10 },
});
