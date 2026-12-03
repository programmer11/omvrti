/**
 * Root: session gate + bottom tab bar (Hub / Feed / Debug).
 * A plain state-based tab switcher is used instead of a navigation library: three
 * screens don't need one, and there's less to debug.
 */
import { StatusBar } from 'expo-status-bar';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import { AuthScreen } from './src/screens/AuthScreen';
import { DebugScreen } from './src/screens/DebugScreen';
import { FeedScreen } from './src/screens/FeedScreen';
import { SignalHubScreen } from './src/screens/SignalHubScreen';
import { SessionProvider, useSession } from './src/session';
import { useTheme } from './src/theme';

const TABS = [
  { key: 'hub', label: 'Signal Hub', icon: '🔌', Screen: SignalHubScreen },
  { key: 'feed', label: 'Feed', icon: '📰', Screen: FeedScreen },
  { key: 'debug', label: 'Debug', icon: '🛠️', Screen: DebugScreen },
] as const;

function Root() {
  const t = useTheme();
  const { ready, token } = useSession();
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('hub');

  if (!ready) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <ActivityIndicator />
      </View>
    );
  }
  if (!token) return <AuthScreen />;

  const Active = TABS.find((x) => x.key === tab)!.Screen;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ flex: 1 }}>
        <Active />
      </View>
      <View style={[styles.tabBar, { backgroundColor: t.card, borderTopColor: t.border }]}>
        {TABS.map((x) => (
          <Pressable key={x.key} onPress={() => setTab(x.key)} style={styles.tab} accessibilityRole="tab" testID={`tab-${x.key}`}>
            <Text style={{ fontSize: 20 }}>{x.icon}</Text>
            <Text style={{ fontSize: 12, fontWeight: '600', color: tab === x.key ? t.primary : t.muted }}>{x.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export default function App() {
  const t = useTheme();
  return (
    <SessionProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
        <StatusBar style="auto" />
        <Root />
      </SafeAreaView>
    </SessionProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabBar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  tab: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 4 },
});
