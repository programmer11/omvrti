/**
 * Live Activity Feed: chronological, filterable list of captured signals. Polls every 4s.
 * Tap an item to inspect the raw provider payload exactly as stored in raw_payload.
 */
import { CATEGORIES, CATEGORY_LABELS, SIGNALS, type CapturedSignal, type Category } from '@omvrti/shared';
import React, { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText, timeAgo, usePolling } from '../hooks';
import { useSession } from '../session';
import { useTheme } from '../theme';
import { Button, Chip, ErrorBanner, Mono } from '../ui';

export function FeedScreen() {
  const t = useTheme();
  const { api } = useSession();
  const [category, setCategory] = useState<Category | undefined>();
  const [q, setQ] = useState('');
  const [older, setOlder] = useState<CapturedSignal[]>([]);
  const [cursor, setCursor] = useState<{ before: string; beforeId: string } | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data, error, loading, refresh } = usePolling(
    async () => {
      const res = await api.feed({ category, q: q || undefined, limit: 30 });
      if (!older.length) setCursor(res.nextBefore && res.nextBeforeId ? { before: res.nextBefore, beforeId: res.nextBeforeId } : null);
      return res;
    },
    4000,
    [category, q],
  );

  const loadMore = async () => {
    if (!cursor) return;
    try {
      const res = await api.feed({ category, q: q || undefined, ...cursor, limit: 30 });
      setOlder((o) => [...o, ...res.items]);
      setCursor(res.nextBefore && res.nextBeforeId ? { before: res.nextBefore, beforeId: res.nextBeforeId } : null);
    } catch (err) {
      setLoadMoreError(errorText(err));
    }
  };

  const resetPaging = () => { setOlder([]); setCursor(null); };
  const seen = new Set<string>();
  const items = [...(data?.items ?? []), ...older].filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={[styles.h1, { color: t.text }]}>Activity</Text>
          <View style={[styles.live, { backgroundColor: error ? t.danger : t.success }]} />
          <Text style={{ color: t.muted, fontSize: 12 }}>{error ? 'offline' : 'live · refreshes every 4s'}</Text>
        </View>
        <TextInput
          value={q}
          onChangeText={(v) => { setQ(v); resetPaging(); }}
          placeholder="Search captured text…"
          placeholderTextColor={t.muted}
          style={[styles.search, { color: t.text, borderColor: t.border, backgroundColor: t.card }]}
        />
        <View style={styles.chips}>
          <Chip label="All" active={!category} onPress={() => { setCategory(undefined); resetPaging(); }} />
          {CATEGORIES.map((c) => (
            <Chip key={c} label={CATEGORY_LABELS[c]} active={category === c} onPress={() => { setCategory(c); resetPaging(); }} />
          ))}
        </View>
        <ErrorBanner message={error ?? loadMoreError} onDismiss={() => setLoadMoreError(null)} />
      </View>

      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        contentContainerStyle={styles.list}
        refreshing={loading && !data}
        onRefresh={refresh}
        ListEmptyComponent={
          !loading ? (
            <Text style={{ color: t.muted, textAlign: 'center', marginTop: 40 }}>
              Nothing captured yet. Connect a signal in the Hub and tap "Send test event".
            </Text>
          ) : undefined
        }
        ListFooterComponent={cursor ? <Button variant="ghost" title="Load older" onPress={loadMore} /> : undefined}
        renderItem={({ item }) => {
          const def = SIGNALS[item.source];
          const open = expanded === item.id;
          return (
            <Pressable onPress={() => setExpanded(open ? null : item.id)} style={[styles.item, { backgroundColor: t.card, borderColor: t.border }]}>
              <View style={styles.itemRow}>
                <Text style={styles.icon}>{def?.icon ?? '•'}</Text>
                <View style={{ flex: 1 }}>
                  <View style={styles.itemMeta}>
                    <Text style={{ color: t.text, fontWeight: '700', fontSize: 13 }}>{def?.label ?? item.source}</Text>
                    <Text style={{ color: t.muted, fontSize: 12 }}>{timeAgo(item.occurredAt)}</Text>
                  </View>
                  <Text style={{ color: t.text, marginTop: 2 }} numberOfLines={open ? undefined : 2}>{item.summaryText}</Text>
                </View>
              </View>
              {open && (
                <View style={{ marginTop: 8 }}>
                  <Text style={{ color: t.muted, fontSize: 12 }}>
                    id {item.id}{'\n'}external id {item.externalEventId ?? '—'}{'\n'}
                    occurred {item.occurredAt} · captured {item.capturedAt}
                  </Text>
                  <Mono>{JSON.stringify(item.rawPayload, null, 2)}</Mono>
                </View>
              )}
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { padding: 16, paddingBottom: 0, maxWidth: 900, width: '100%', alignSelf: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  h1: { fontSize: 26, fontWeight: '800' },
  live: { width: 8, height: 8, borderRadius: 4 },
  search: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, marginBottom: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap' },
  list: { padding: 16, paddingTop: 4, maxWidth: 900, width: '100%', alignSelf: 'center' },
  item: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 8 },
  itemRow: { flexDirection: 'row', gap: 10 },
  itemMeta: { flexDirection: 'row', justifyContent: 'space-between' },
  icon: { fontSize: 22 },
});
