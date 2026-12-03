import { useColorScheme } from 'react-native';

const light = {
  bg: '#f6f7f9',
  card: '#ffffff',
  text: '#111827',
  muted: '#6b7280',
  border: '#e5e7eb',
  primary: '#4f46e5',
  primaryText: '#ffffff',
  success: '#16a34a',
  warning: '#d97706',
  danger: '#dc2626',
  chip: '#eef2ff',
  code: '#f3f4f6',
};

const dark: typeof light = {
  bg: '#0b0d12',
  card: '#151922',
  text: '#f3f4f6',
  muted: '#9ca3af',
  border: '#262b36',
  primary: '#818cf8',
  primaryText: '#0b0d12',
  success: '#22c55e',
  warning: '#f59e0b',
  danger: '#f87171',
  chip: '#1e2233',
  code: '#0f1218',
};

export type Theme = typeof light;
export const useTheme = (): Theme => (useColorScheme() === 'dark' ? dark : light);
