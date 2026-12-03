import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { errorText } from '../hooks';
import { useSession } from '../session';
import { useTheme } from '../theme';
import { Button, Card, ErrorBanner, Input } from '../ui';

export function AuthScreen() {
  const t = useTheme();
  const { api, signIn, apiUrl } = useSession();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.register({ email, password, fullName: fullName || undefined });
      await signIn(res.token, res.user);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={[styles.logo, { color: t.text }]}>Omvrti</Text>
        <Text style={[styles.tagline, { color: t.muted }]}>Every signal you care about, in one place.</Text>

        <Card>
          <View style={styles.tabs}>
            {(['login', 'register'] as const).map((m) => (
              <Pressable key={m} onPress={() => { setMode(m); setError(null); }} style={[styles.tab, mode === m && { borderBottomColor: t.primary }]}>
                <Text style={{ color: mode === m ? t.primary : t.muted, fontWeight: '600' }}>{m === 'login' ? 'Log in' : 'Create account'}</Text>
              </Pressable>
            ))}
          </View>

          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          {mode === 'register' && <Input label="Full name (optional)" value={fullName} onChangeText={setFullName} autoCapitalize="words" />}
          <Input label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoComplete="email" testID="email" />
          <Input label="Password" value={password} onChangeText={setPassword} secureTextEntry placeholder={mode === 'register' ? 'At least 8 characters' : ''} onSubmitEditing={submit} testID="password" />
          <Button title={mode === 'login' ? 'Log in' : 'Create account'} onPress={submit} loading={busy} testID="submit" />
        </Card>

        <Button
          variant="ghost"
          title="Use seeded demo account"
          onPress={() => { setMode('login'); setEmail('demo@omvrti.dev'); setPassword('password123'); }}
        />
        <Text style={[styles.footer, { color: t.muted }]}>API: {apiUrl} · change it in the Debug tab after login, or set EXPO_PUBLIC_API_URL</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 72, maxWidth: 460, width: '100%', alignSelf: 'center' },
  logo: { fontSize: 34, fontWeight: '800', textAlign: 'center' },
  tagline: { textAlign: 'center', marginBottom: 24, marginTop: 4 },
  tabs: { flexDirection: 'row', marginBottom: 16 },
  tab: { flex: 1, alignItems: 'center', paddingBottom: 8, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  footer: { textAlign: 'center', fontSize: 12, marginTop: 12 },
});
