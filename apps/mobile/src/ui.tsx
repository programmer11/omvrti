/** Tiny UI kit; deliberately dependency-free. */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native';
import { useTheme } from './theme';

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.card, borderColor: t.border }, style]}>{children}</View>;
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
export function Button({
  title, onPress, variant = 'primary', loading, disabled, small, testID,
}: { title: string; onPress: () => void; variant?: Variant; loading?: boolean; disabled?: boolean; small?: boolean; testID?: string }) {
  const t = useTheme();
  const bg = variant === 'primary' ? t.primary : variant === 'danger' ? t.danger : variant === 'secondary' ? t.chip : 'transparent';
  const fg = variant === 'primary' || variant === 'danger' ? t.primaryText : t.primary;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
      ]}
    >
      {loading ? <ActivityIndicator color={fg} size="small" /> : <Text style={[styles.buttonText, small && { fontSize: 13 }, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Input(props: TextInputProps & { label: string }) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={[styles.label, { color: t.muted }]}>{props.label}</Text>
      <TextInput
        placeholderTextColor={t.muted}
        autoCapitalize="none"
        {...props}
        style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }, props.style]}
      />
    </View>
  );
}

export function Badge({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

export function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={[styles.chip, { backgroundColor: active ? t.primary : t.chip }]}>
      <Text style={{ color: active ? t.primaryText : t.text, fontSize: 13, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

/** Errors always show the API error code + requestId so they can be matched to API logs. */
export function ErrorBanner({ message, onDismiss }: { message: string | null; onDismiss?: () => void }) {
  const t = useTheme();
  if (!message) return null;
  return (
    <Pressable onPress={onDismiss} style={[styles.error, { borderColor: t.danger }]}>
      <Text selectable style={{ color: t.danger, fontSize: 13 }}>⚠️ {message}</Text>
    </Pressable>
  );
}

export function Mono({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return (
    <Text selectable style={[styles.mono, { backgroundColor: t.code, color: t.text }]}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 14, marginBottom: 12 },
  button: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  buttonSmall: { paddingVertical: 7, paddingHorizontal: 12, minHeight: 34 },
  buttonText: { fontWeight: '600', fontSize: 15 },
  label: { fontSize: 13, marginBottom: 4, fontWeight: '500' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  badge: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
  dot: { width: 6, height: 6, borderRadius: 3, marginRight: 5 },
  badgeText: { fontSize: 12, fontWeight: '600' },
  chip: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, marginRight: 8, marginBottom: 8 },
  error: { borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 12 },
  mono: { fontFamily: 'Menlo, monospace', fontSize: 12, padding: 8, borderRadius: 6, marginTop: 6 },
});
