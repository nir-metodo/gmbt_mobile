import { Stack } from 'expo-router';

export default function MoreLayout() {
  return (
    <Stack screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="media" />
      <Stack.Screen name="phone-calls" />
      <Stack.Screen name="users" />
      <Stack.Screen name="settings" />
      <Stack.Screen name="notifications" />
      <Stack.Screen name="cases" />
      <Stack.Screen name="quotes" />
      <Stack.Screen name="esignature" />
      <Stack.Screen name="submissions" />
      <Stack.Screen name="reports" />
      <Stack.Screen name="dashboard" />
      <Stack.Screen name="campaigns" />
      <Stack.Screen name="templates" />
      <Stack.Screen name="botomations" />
      <Stack.Screen name="gambot-ai" />
      <Stack.Screen name="form-flows" />
      <Stack.Screen name="connections" />
      <Stack.Screen name="integrations" />
      <Stack.Screen name="employees" />
      <Stack.Screen name="orders" />
      <Stack.Screen name="customers" />
      <Stack.Screen name="catalog" />
      <Stack.Screen name="expenses" />
      <Stack.Screen name="transactions" />
      <Stack.Screen name="calendar" />
      <Stack.Screen name="email" />
    </Stack>
  );
}
