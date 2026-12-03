/**
 * Debug tab: everything needed to diagnose the app ↔ API link from the device itself.
 *  - which API URL the app is using (editable; saved on the device)
 *  - API health + DB status
 *  - signed-in user + token expiry
 *  - the last 50 API calls with status, duration and server requestId
 *    (search the API logs or open /debug?requestId=<id> for that request's trace)
 */
import React, { useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { errorText } from '../hooks';
import { DEFAULT_API_URL, useSession } from '../session';
import { useTheme } from '../theme';
import { Button, Card, Input, Mono } from '../ui';

function tokenExpiry(token: string | null): string {
  if (!token) return '—';
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')));
    return new Date(payload.exp * 1000).toLocaleString();
  } catch {
    return 'unreadable';
  }
}

export function DebugScreen() {
  const t = useTheme();
  const { api, apiUrl, setApiUrl, user, token, signOut, logVersion } = useSession();
  const [urlDraft, setUrlDraft] = useState(apiUrl);
  const [health, setHealth] = useState<string | null>(null);

  const checkHealth = async () => {
    setHealth('checking…');
    try {
      setHealth(JSON.stringify(await api.health()));
    } catch (err) {
      setHealth(`❌ ${errorText(err)}`);
    }
  };
  const openDashboard = () => {
    const url = `${apiUrl}/debug`;
    if (Platform.OS === 'web') window.open(url, '_blank');
    else Linking.openURL(url);
  };

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.container}>
      <Text style={[styles.h1, { color: t.text }]}>Debug</Text>

      <Card>
        <Text style={[styles.h2, { color: t.text }]}>API connection</Text>
        <Input label={`API base URL (default ${DEFAULT_API_URL})`} value={urlDraft} onChangeText={setUrlDraft} />
        <View style={styles.row}>
          <Button small title="Save URL" onPress={() => setApiUrl(urlDraft)} />
          <Button small variant="secondary" title="Reset" onPress={() => { setApiUrl(null); setUrlDraft(DEFAULT_API_URL); }} />
          <Button small variant="secondary" title="Check health" onPress={checkHealth} />
          <Button small variant="secondary" title="Open API debug dashboard" onPress={openDashboard} />
        </View>
        {health && <Mono>{health}</Mono>}
      </Card>

      <Card>
        <Text style={[styles.h2, { color: t.text }]}>Session</Text>
        <Text selectable style={{ color: t.muted }}>
          user {user?.email} ({user?.id}){'\n'}token expires {tokenExpiry(token)}{'\n'}platform {Platform.OS} · dev {String(__DEV__)}
        </Text>
        <View style={[styles.row, { marginTop: 10 }]}>
          <Button small variant="danger" title="Sign out" onPress={signOut} />
        </View>
      </Card>

      <Card>
        <Text style={[styles.h2, { color: t.text }]}>Recent API calls ({api.requestLog.length})</Text>
        <Text style={{ color: t.muted, fontSize: 12, marginBottom: 6 }} key={logVersion}>
          Newest first. The req id matches reqId in the API console.
        </Text>
        {api.requestLog.map((e) => {
          const bad = e.status === 'NETWORK_ERROR' || e.status >= 400;
          return (
            <View key={e.id} style={[styles.logRow, { borderColor: t.border }]}>
              <Text selectable style={{ color: bad ? t.danger : t.text, fontFamily: 'Menlo, monospace', fontSize: 12 }}>
                {e.at.slice(11, 19)} {e.method} {e.path} → {e.status} · {e.durationMs}ms{e.requestId ? ` · req ${e.requestId}` : ''}
              </Text>
              {e.error && <Text selectable style={{ color: t.danger, fontSize: 12 }}>{e.error}</Text>}
            </View>
          );
        })}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingBottom: 40, maxWidth: 900, width: '100%', alignSelf: 'center' },
  h1: { fontSize: 26, fontWeight: '800', marginBottom: 12 },
  h2: { fontSize: 16, fontWeight: '700', marginBottom: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  logRow: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 5 },
});
