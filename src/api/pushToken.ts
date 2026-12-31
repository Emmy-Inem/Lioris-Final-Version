import { Platform } from 'react-native';

/**
 * The Expo push token of this device WITHOUT asking for permission: only when
 * notification permission was already granted on a physical iOS/Android device.
 * Isolated from src/api/notifications.ts so expo-notifications is never bundled on web.
 */
export async function currentDevicePushToken(): Promise<string | null> {
  if (Platform.OS === 'web') return null;
  try {
    const Notifications = await import('expo-notifications');
    const { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') return null;
    const Constants = (await import('expo-constants')).default;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId;
    // Sign-out must never hang on Expo's servers: give up after 4 seconds.
    const response = await Promise.race([
      Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    return response?.data || null;
  } catch {
    return null;
  }
}
